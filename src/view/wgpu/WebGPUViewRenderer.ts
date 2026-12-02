/**
 * High-level WebGPU View Renderer for Mythic Editor.
 * Translates visible viewport lines, Tree-sitter tokens, gutter numbers,
 * selection highlights, and cursor into instanced WebGPU draw passes.
 */

import { ILineToken } from '../RenderedLinesCollection';
import { forEachGrapheme, GlyphAtlas } from './GlyphAtlas';
import { InstanceBuffer } from './InstanceBuffer';
import { WebGPUBackend, WgpuDrawPass } from './WebGPUBackend';
import { packColor } from './wgpuTypes';

export interface WgpuTelemetry {
  status: 'uninitialized' | 'initializing' | 'ready' | 'unsupported' | 'lost';
  error?: string;
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  uploadedBytes: number;
  rectInstances: number;
  glyphInstances: number;
  atlasGlyphs: number;
  atlasOccupancy: number;
}

export interface WgpuRenderSnapshot {
  viewportWidth: number;
  viewportHeight: number;
  scrollLeft: number;
  scrollTop: number;
  gutterWidth: number;
  lineHeight: number;
  charWidth: number;
  spaceWidth: number;
  fontFamily: string;
  fontSize: number;

  startViewLine: number;
  endViewLine: number;
  totalViewLines: number;
  scrollOnly?: boolean;
  getViewLineContent: (viewLine: number) => string;
  getViewLineTokens: (viewLine: number) => ILineToken[] | undefined;
  getModelLineNumber: (viewLine: number) => number;
  isFirstWrappedSegment: (viewLine: number) => boolean;

  activeViewLine: number;
  activeModelLine: number;
  isFocused: boolean;
  cursorViewLine: number;
  cursorPixelLeft: number;
  selectionRects: Array<{ top: number; left: number; width: number; height: number }>;
}

const TOKEN_COLORS: Record<string, number> = {
  keyword: packColor('#c678dd'),
  string: packColor('#98c379'),
  comment: packColor('#5c6370'),
  number: packColor('#d19a66'),
  function: packColor('#61afef'),
  'function.builtin': packColor('#56b6c2'),
  'function.method': packColor('#61afef'),
  variable: packColor('#abb2bf'),
  'variable.parameter': packColor('#abb2bf'),
  'variable.builtin': packColor('#e5c07b'),
  property: packColor('#e5c07b'),
  type: packColor('#e5c07b'),
  'type.builtin': packColor('#e5c07b'),
  tag: packColor('#e06c75'),
  attribute: packColor('#d19a66'),
  label: packColor('#61afef'),
  operator: packColor('#56b6c2'),
  constant: packColor('#d19a66'),
  'constant.builtin': packColor('#e5c07b'),
  punctuation: packColor('#abb2bf'),
};

const COLOR_BG = packColor('#282c34');
const COLOR_FG = packColor('#abb2bf');
const COLOR_LINE_HIGHLIGHT = packColor('#2c313a');
const COLOR_SELECTION = packColor('#3e4451');
const COLOR_CURSOR = packColor('#528bff');
const COLOR_GUTTER_BG = packColor('#282c34');
const COLOR_GUTTER_FG = packColor('#495162');
const COLOR_GUTTER_ACTIVE_FG = packColor('#abb2bf');

export class WebGPUViewRenderer {
  readonly canvas: HTMLCanvasElement;
  private backend = new WebGPUBackend();
  private atlas: GlyphAtlas;
  private rectBuffer = new InstanceBuffer(5, 512);
  private glyphBuffer = new InstanceBuffer(10, 4096);

  private status: WgpuTelemetry['status'] = 'uninitialized';
  private errorMessage: string | undefined;
  private onTelemetry?: (t: WgpuTelemetry) => void;

  private lastFrameTs = 0;
  private smoothedFps = 0;
  private cursorBlinkOn = true;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private lastSnapshot: WgpuRenderSnapshot | null = null;

  // Overscan window cache for zero-upload pure scrolling
  private static readonly OVERSCAN_LINES = 40;
  private static readonly OVERSCAN_EDIT_LINES = 4;
  private cachedStartLine = -1;
  private cachedEndLine = -1;
  private cachedGutterWidth = -1;
  private cachedViewportHeight = -1;
  private cachedContentRectFirst = 0;
  private cachedContentRectCount = 0;
  private cachedContentGlyphFirst = 0;
  private cachedContentGlyphCount = 0;
  private cachedGutterRectFirst = 0;
  private cachedGutterRectCount = 0;
  private cachedGutterGlyphFirst = 0;
  private cachedGutterGlyphCount = 0;

  constructor(onTelemetry?: (t: WgpuTelemetry) => void) {
    this.onTelemetry = onTelemetry;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'mythic-wgpu-canvas';
    this.canvas.style.position = 'absolute';
    this.canvas.style.inset = '0';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.pointerEvents = 'none';
    this.canvas.style.zIndex = '6';

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1;
    this.atlas = new GlyphAtlas(2048, dpr);

    this.backend.onLost = (reason) => {
      this.status = 'lost';
      this.errorMessage = reason;
      this.emitTelemetry(0, 0, 0);
    };
  }

  get isReady(): boolean {
    return this.status === 'ready';
  }

  get currentStatus(): WgpuTelemetry['status'] {
    return this.status;
  }

  async init(): Promise<boolean> {
    if (this.status === 'ready') return true;
    if (this.status === 'initializing') return false;

    this.status = 'initializing';
    try {
      await this.backend.init(this.canvas);
      this.status = 'ready';
      this.errorMessage = undefined;
      this.startBlinkLoop();
      if (this.lastSnapshot) {
        this.render(this.lastSnapshot);
      } else {
        this.emitTelemetry(0, 0, 0);
      }
      return true;
    } catch (err) {
      this.status = 'unsupported';
      this.errorMessage = err instanceof Error ? err.message : String(err);
      this.emitTelemetry(0, 0, 0);
      return false;
    }
  }

  private startBlinkLoop(): void {
    if (this.blinkTimer) return;
    this.blinkTimer = setInterval(() => {
      if (this.status !== 'ready' || !this.lastSnapshot?.isFocused) return;
      this.cursorBlinkOn = !this.cursorBlinkOn;
      this.render({ ...this.lastSnapshot, scrollOnly: false });
    }, 530);
  }

  resetCursorBlink(): void {
    this.cursorBlinkOn = true;
  }

  render(snapshot: WgpuRenderSnapshot): void {
    this.lastSnapshot = snapshot;
    if (this.status !== 'ready') {
      return;
    }

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1;

    const resized = this.backend.resize(this.canvas, snapshot.viewportWidth, snapshot.viewportHeight, dpr);
    const atlasReconfigured = this.atlas.configure(dpr, snapshot.fontFamily, snapshot.fontSize, snapshot.lineHeight);

    const {
      viewportWidth,
      viewportHeight,
      scrollLeft,
      scrollTop,
      gutterWidth,
      lineHeight,
      spaceWidth,
      startViewLine,
      endViewLine,
      totalViewLines,
    } = snapshot;

    const cacheHit =
      Boolean(snapshot.scrollOnly) &&
      !resized &&
      !atlasReconfigured &&
      this.cachedStartLine >= 1 &&
      startViewLine >= this.cachedStartLine &&
      endViewLine <= this.cachedEndLine &&
      gutterWidth === this.cachedGutterWidth &&
      viewportHeight === this.cachedViewportHeight;

    if (!cacheHit) {
      this.rectBuffer.reset();
      this.glyphBuffer.reset();

      const overscan = snapshot.scrollOnly
        ? WebGPUViewRenderer.OVERSCAN_LINES
        : WebGPUViewRenderer.OVERSCAN_EDIT_LINES;
      const packStart = Math.max(1, startViewLine - overscan);
      const packEnd = Math.min(Math.max(1, totalViewLines), endViewLine + overscan);

      // 1. Content Rects (active line, selection, cursor)
      const contentRectFirst = this.rectBuffer.count;
      const contentWidth = Math.max(viewportWidth - gutterWidth, 16384);

      if (snapshot.activeViewLine >= packStart && snapshot.activeViewLine <= packEnd) {
        const y = (snapshot.activeViewLine - 1) * lineHeight;
        this.rectBuffer.pushRect(gutterWidth, y, contentWidth, lineHeight, COLOR_LINE_HIGHLIGHT);
      }

      for (const sel of snapshot.selectionRects) {
        this.rectBuffer.pushRect(gutterWidth + sel.left, sel.top, sel.width, sel.height, COLOR_SELECTION);
      }

      if (snapshot.isFocused && this.cursorBlinkOn) {
        const cy = (snapshot.cursorViewLine - 1) * lineHeight;
        this.rectBuffer.pushRect(gutterWidth + snapshot.cursorPixelLeft, cy, 2, lineHeight, COLOR_CURSOR);
      }
      this.cachedContentRectFirst = contentRectFirst;
      this.cachedContentRectCount = this.rectBuffer.count - contentRectFirst;

      // 2. Content Glyphs (overscan lines + syntax tokens)
      const contentGlyphFirst = this.glyphBuffer.count;
      for (let viewLine = packStart; viewLine <= packEnd; viewLine++) {
        const text = snapshot.getViewLineContent(viewLine);
        if (!text) continue;

        const tokens = snapshot.getViewLineTokens(viewLine);
        const lineY = (viewLine - 1) * lineHeight;
        let cursorX = gutterWidth;
        let tokenIdx = 0;

        forEachGrapheme(text, (grapheme, startOffset) => {
          if (grapheme === ' ') {
            cursorX += spaceWidth;
            return;
          }
          if (grapheme === '\t') {
            cursorX += spaceWidth * 2;
            return;
          }

          let color = COLOR_FG;
          if (tokens && tokens.length > 0) {
            while (tokenIdx < tokens.length && tokens[tokenIdx].endIndex <= startOffset) {
              tokenIdx++;
            }
            if (tokenIdx < tokens.length) {
              const tok = tokens[tokenIdx];
              if (startOffset >= tok.startIndex && startOffset < tok.endIndex) {
                color = TOKEN_COLORS[tok.type] ?? COLOR_FG;
              }
            }
          }

          const entry = this.atlas.getGlyph(grapheme);
          if (entry.cssW > 0 && entry.cssH > 0) {
            this.glyphBuffer.pushGlyph(
              cursorX + entry.ox,
              lineY + entry.oy,
              entry.cssW,
              entry.cssH,
              entry.u0,
              entry.v0,
              entry.u1,
              entry.v1,
              color,
              entry.colored
            );
          }
          cursorX += entry.advance || snapshot.charWidth;
        });
      }
      this.cachedContentGlyphFirst = contentGlyphFirst;
      this.cachedContentGlyphCount = this.glyphBuffer.count - contentGlyphFirst;

      // 3. Gutter Rects (screen-space background: offsetX = 0, offsetY = 0)
      const gutterRectFirst = this.rectBuffer.count;
      this.rectBuffer.pushRect(0, 0, gutterWidth, viewportHeight, COLOR_GUTTER_BG);
      this.cachedGutterRectFirst = gutterRectFirst;
      this.cachedGutterRectCount = this.rectBuffer.count - gutterRectFirst;

      // 4. Gutter Glyphs (line numbers for overscan window)
      const gutterGlyphFirst = this.glyphBuffer.count;
      const rightEdge = gutterWidth - 12;
      for (let viewLine = packStart; viewLine <= packEnd; viewLine++) {
        if (!snapshot.isFirstWrappedSegment(viewLine)) continue;
        const modelLine = snapshot.getModelLineNumber(viewLine);
        const label = String(modelLine);
        const isActive = modelLine === snapshot.activeModelLine;
        const color = isActive ? COLOR_GUTTER_ACTIVE_FG : COLOR_GUTTER_FG;
        const lineY = (viewLine - 1) * lineHeight;

        let totalW = 0;
        const entries = [];
        for (let i = 0; i < label.length; i++) {
          const e = this.atlas.getGlyph(label[i]);
          entries.push(e);
          totalW += e.advance || snapshot.charWidth;
        }

        let gx = rightEdge - totalW;
        for (const e of entries) {
          if (e.cssW > 0 && e.cssH > 0) {
            this.glyphBuffer.pushGlyph(
              gx + e.ox,
              lineY + e.oy,
              e.cssW,
              e.cssH,
              e.u0,
              e.v0,
              e.u1,
              e.v1,
              color,
              false
            );
          }
          gx += e.advance || snapshot.charWidth;
        }
      }
      this.cachedGutterGlyphFirst = gutterGlyphFirst;
      this.cachedGutterGlyphCount = this.glyphBuffer.count - gutterGlyphFirst;

      this.cachedStartLine = packStart;
      this.cachedEndLine = packEnd;
      this.cachedGutterWidth = gutterWidth;
      this.cachedViewportHeight = viewportHeight;
    }

    const atlasBytes = this.backend.syncAtlas(this.atlas);

    const contentClip = {
      x: gutterWidth,
      y: 0,
      w: Math.max(0, viewportWidth - gutterWidth),
      h: viewportHeight,
    };
    const gutterClip = {
      x: 0,
      y: 0,
      w: gutterWidth,
      h: viewportHeight,
    };

    const passes: WgpuDrawPass[] = [
      {
        kind: 'rect',
        buffer: this.rectBuffer,
        first: this.cachedContentRectFirst,
        count: this.cachedContentRectCount,
        offsetX: scrollLeft,
        offsetY: scrollTop,
        clip: contentClip,
      },
      {
        kind: 'glyph',
        buffer: this.glyphBuffer,
        first: this.cachedContentGlyphFirst,
        count: this.cachedContentGlyphCount,
        offsetX: scrollLeft,
        offsetY: scrollTop,
        clip: contentClip,
      },
      {
        kind: 'rect',
        buffer: this.rectBuffer,
        first: this.cachedGutterRectFirst,
        count: this.cachedGutterRectCount,
        offsetX: 0,
        offsetY: 0,
        clip: gutterClip,
      },
      {
        kind: 'glyph',
        buffer: this.glyphBuffer,
        first: this.cachedGutterGlyphFirst,
        count: this.cachedGutterGlyphCount,
        offsetX: 0,
        offsetY: scrollTop,
        clip: gutterClip,
      },
    ];

    const stats = this.backend.render(COLOR_BG, passes);
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const frameTimeMs = Math.max(0.01, t1 - t0);

    if (this.lastFrameTs > 0) {
      const dt = t1 - this.lastFrameTs;
      if (dt > 0 && dt < 250) {
        const instFps = 1000 / dt;
        this.smoothedFps = this.smoothedFps === 0 ? instFps : this.smoothedFps * 0.85 + instFps * 0.15;
      } else if (dt >= 400) {
        // Ignore cursor-blink idle intervals
        this.smoothedFps = 0;
      }
    }
    this.lastFrameTs = t1;

    this.emitTelemetry(frameTimeMs, stats.drawCalls, stats.uploadedBytes + atlasBytes);
  }

  private emitTelemetry(frameTimeMs: number, drawCalls: number, uploadedBytes: number): void {
    this.onTelemetry?.({
      status: this.status,
      error: this.errorMessage,
      fps: Math.round(this.smoothedFps),
      frameTimeMs: Number(frameTimeMs.toFixed(2)),
      drawCalls,
      uploadedBytes,
      rectInstances: this.rectBuffer.count,
      glyphInstances: this.glyphBuffer.count,
      atlasGlyphs: this.atlas.glyphCount,
      atlasOccupancy: Number((this.atlas.occupancy * 100).toFixed(1)),
    });
  }

  destroy(): void {
    if (this.blinkTimer) {
      clearInterval(this.blinkTimer);
      this.blinkTimer = null;
    }
    this.backend.destroy();
    this.canvas.remove();
  }
}
