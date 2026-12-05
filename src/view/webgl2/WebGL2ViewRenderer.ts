/**
 * High-level WebGL2 View Renderer for Mythic Editor.
 * Translates visible viewport lines, Tree-sitter tokens, gutter numbers,
 * selection highlights, and cursor into instanced WebGL2 draw passes.
 */

import { ILineToken } from '../RenderedLinesCollection';
import { forEachGrapheme, GlyphAtlas, isPrintableAsciiOrTab } from './GlyphAtlas';
import { InstanceBuffer } from './InstanceBuffer';
import { WebGL2Backend } from './WebGL2Backend';
import { type WebGL2DrawPass, packColor } from './webgl2Types';

export interface WebGL2Telemetry {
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

export interface WebGL2RenderSnapshot {
  viewportWidth: number;
  viewportHeight: number;
  scrollLeft: number;
  scrollTop: number;
  gutterWidth: number;
  lineHeight: number;
  charWidth: number;
  spaceWidth: number;
  tabSize?: number;
  fontFamily: string;
  fontSize: number;

  startViewLine: number;
  endViewLine: number;
  totalViewLines: number;
  scrollOnly?: boolean;
  /** Monotonic content/token/layout revision; unchanged revisions reuse static glyph buffers across caret moves. */
  contentVersion?: number;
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

export class WebGL2ViewRenderer {
  readonly canvas: HTMLCanvasElement;
  private backend = new WebGL2Backend();
  private atlas: GlyphAtlas;

  // Split buffers: dynamic overlays (cursor/selection/active line) are isolated from static text & gutter
  private overlayRectBuffer = new InstanceBuffer(5, 128);
  private contentGlyphBuffer = new InstanceBuffer(10, 4096);
  private gutterRectBuffer = new InstanceBuffer(5, 8);
  private gutterGlyphBuffer = new InstanceBuffer(10, 512);

  private status: WebGL2Telemetry['status'] = 'uninitialized';
  private errorMessage: string | undefined;
  private onTelemetry?: (t: WebGL2Telemetry) => void;
  private onContextLost?: (reason: string) => void;

  private lastFrameTs = 0;
  private smoothedFps = 0;
  private cursorBlinkOn = true;
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private lastSnapshot: WebGL2RenderSnapshot | null = null;

  // Overscan window cache for zero-upload scrolling & caret navigation
  private static readonly OVERSCAN_LINES = 40;
  private static readonly OVERSCAN_EDIT_LINES = 4;
  private static readonly HORIZ_OVERSCAN_PX = 512;
  private static readonly HORIZ_MARGIN_PX = 32;

  private cachedStartLine = -1;
  private cachedEndLine = -1;
  private cachedGutterWidth = -1;
  private cachedViewportWidth = -1;
  private cachedViewportHeight = -1;
  private cachedLineHeight = -1;
  private cachedCharWidth = -1;
  private cachedSpaceWidth = -1;
  private cachedTabSize = -1;
  private cachedContentVersion: number | undefined = undefined;
  private cachedActiveModelLine = -1;

  // Horizontal culling bounds when any visible/overscan line exceeds viewport + overscan
  private cachedHasHorizCull = false;
  private cachedHorizMinScrollLeft = 0;
  private cachedHorizMaxScrollRight = 0;

  // Gutter background rect cache
  private cachedGutterRectW = -1;
  private cachedGutterRectH = -1;

  // Maps modelLine -> (firstGlyph * 1024 + glyphCount) for O(1) active-line recoloring
  private gutterLinePackMap = new Map<number, number>();

  // Overlay rect cache so pure scrolls don't rebuild or re-upload cursor/selection rects
  private cachedOverlayValid = false;
  private cachedOverlayActiveViewLine = -1;
  private cachedOverlayCursorViewLine = -1;
  private cachedOverlayCursorLeft = -1;
  private cachedOverlayFocused = false;
  private cachedOverlayBlinkOn = true;
  private cachedOverlayGutterW = -1;
  private cachedOverlayLineH = -1;
  private cachedOverlayContentW = 0;
  private cachedOverlaySelSnap: Array<{ top: number; left: number; width: number; height: number }> = [];

  constructor(onTelemetry?: (t: WebGL2Telemetry) => void, onContextLost?: (reason: string) => void) {
    this.onTelemetry = onTelemetry;
    this.onContextLost = onContextLost;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'mythic-webgl2-canvas';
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
      this.onContextLost?.(reason);
    };
  }

  get isReady(): boolean {
    return this.status === 'ready';
  }

  get currentStatus(): WebGL2Telemetry['status'] {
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
      this.renderOverlayOnly(this.lastSnapshot);
    }, 530);
  }

  resetCursorBlink(): void {
    this.cursorBlinkOn = true;
  }

  private renderOverlayOnly(snapshot: WebGL2RenderSnapshot): void {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.syncOverlayRects(snapshot, this.cachedStartLine, this.cachedEndLine);
    const stats = this.submitPasses(snapshot);
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.recordFrameTiming(t1, Math.max(0.01, t1 - t0));
    this.emitTelemetry(Math.max(0.01, t1 - t0), stats.drawCalls, stats.uploadedBytes);
  }

  private selectionRectsEqual(
    a: Array<{ top: number; left: number; width: number; height: number }>,
    b: Array<{ top: number; left: number; width: number; height: number }>
  ): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (
        a[i].top !== b[i].top ||
        a[i].left !== b[i].left ||
        a[i].width !== b[i].width ||
        a[i].height !== b[i].height
      ) {
        return false;
      }
    }
    return true;
  }

  private syncOverlayRects(snapshot: WebGL2RenderSnapshot, packStart: number, packEnd: number): void {
    const { viewportWidth, scrollLeft, gutterWidth, lineHeight, selectionRects } = snapshot;
    const minNeededContentW = Math.max(viewportWidth - gutterWidth, scrollLeft + viewportWidth + 4096, 16384);
    const activeInWindow = snapshot.activeViewLine >= packStart && snapshot.activeViewLine <= packEnd;
    const effectiveActiveLine = activeInWindow ? snapshot.activeViewLine : -1;

    if (
      this.cachedOverlayValid &&
      this.cachedOverlayActiveViewLine === effectiveActiveLine &&
      this.cachedOverlayCursorViewLine === snapshot.cursorViewLine &&
      this.cachedOverlayCursorLeft === snapshot.cursorPixelLeft &&
      this.cachedOverlayFocused === snapshot.isFocused &&
      this.cachedOverlayBlinkOn === this.cursorBlinkOn &&
      this.cachedOverlayGutterW === gutterWidth &&
      this.cachedOverlayLineH === lineHeight &&
      this.cachedOverlayContentW >= minNeededContentW &&
      this.selectionRectsEqual(this.cachedOverlaySelSnap, selectionRects)
    ) {
      return;
    }

    this.overlayRectBuffer.reset();
    if (activeInWindow) {
      const y = (snapshot.activeViewLine - 1) * lineHeight;
      this.overlayRectBuffer.pushRect(gutterWidth, y, minNeededContentW, lineHeight, COLOR_LINE_HIGHLIGHT);
    }

    for (let i = 0; i < selectionRects.length; i++) {
      const sel = selectionRects[i];
      this.overlayRectBuffer.pushRect(gutterWidth + sel.left, sel.top, sel.width, sel.height, COLOR_SELECTION);
    }

    if (snapshot.isFocused && this.cursorBlinkOn) {
      const cy = (snapshot.cursorViewLine - 1) * lineHeight;
      this.overlayRectBuffer.pushRect(gutterWidth + snapshot.cursorPixelLeft, cy, 2, lineHeight, COLOR_CURSOR);
    }

    this.cachedOverlayValid = true;
    this.cachedOverlayActiveViewLine = effectiveActiveLine;
    this.cachedOverlayCursorViewLine = snapshot.cursorViewLine;
    this.cachedOverlayCursorLeft = snapshot.cursorPixelLeft;
    this.cachedOverlayFocused = snapshot.isFocused;
    this.cachedOverlayBlinkOn = this.cursorBlinkOn;
    this.cachedOverlayGutterW = gutterWidth;
    this.cachedOverlayLineH = lineHeight;
    this.cachedOverlayContentW = minNeededContentW;
    if (selectionRects.length === 0) {
      if (this.cachedOverlaySelSnap.length > 0) this.cachedOverlaySelSnap = [];
    } else {
      this.cachedOverlaySelSnap = selectionRects.map((r) => ({ ...r }));
    }
  }

  private recolorGutterModelLine(modelLine: number, color: number): void {
    const packed = this.gutterLinePackMap.get(modelLine);
    if (packed === undefined) return;
    const first = Math.floor(packed / 1024);
    const count = packed % 1024;
    if (count <= 0) return;
    const u32 = this.gutterGlyphBuffer.u32;
    for (let k = 0; k < count; k++) {
      u32[(first + k) * 10 + 8] = color;
    }
    this.gutterGlyphBuffer.markDirtyFrom(first);
  }

  render(snapshot: WebGL2RenderSnapshot): void {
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
      gutterWidth,
      lineHeight,
      charWidth,
      spaceWidth,
      startViewLine,
      endViewLine,
      totalViewLines,
    } = snapshot;
    const tabSize = Math.max(1, snapshot.tabSize ?? 2);

    const contentVersionMatches =
      snapshot.contentVersion !== undefined
        ? snapshot.contentVersion === this.cachedContentVersion
        : Boolean(snapshot.scrollOnly);

    const horizHit =
      !this.cachedHasHorizCull ||
      (viewportWidth === this.cachedViewportWidth &&
        scrollLeft >= this.cachedHorizMinScrollLeft &&
        scrollLeft + viewportWidth <= this.cachedHorizMaxScrollRight);

    const staticHit =
      contentVersionMatches &&
      !resized &&
      !atlasReconfigured &&
      horizHit &&
      this.cachedStartLine >= 1 &&
      startViewLine >= this.cachedStartLine &&
      endViewLine <= this.cachedEndLine &&
      gutterWidth === this.cachedGutterWidth &&
      viewportHeight === this.cachedViewportHeight &&
      lineHeight === this.cachedLineHeight &&
      charWidth === this.cachedCharWidth &&
      spaceWidth === this.cachedSpaceWidth &&
      tabSize === this.cachedTabSize;

    if (!staticHit) {
      const isEdit =
        snapshot.contentVersion !== undefined
          ? snapshot.contentVersion !== this.cachedContentVersion
          : !snapshot.scrollOnly;
      const overscan = isEdit ? WebGL2ViewRenderer.OVERSCAN_EDIT_LINES : WebGL2ViewRenderer.OVERSCAN_LINES;
      const packStart = Math.max(1, startViewLine - overscan);
      const packEnd = Math.min(Math.max(1, totalViewLines), endViewLine + overscan);

      // 1. Content Glyphs (overscan lines + syntax tokens + horizontal viewport culling)
      this.contentGlyphBuffer.reset();
      const cullMinX = gutterWidth + scrollLeft - WebGL2ViewRenderer.HORIZ_OVERSCAN_PX;
      const cullMaxX = gutterWidth + scrollLeft + viewportWidth + WebGL2ViewRenderer.HORIZ_OVERSCAN_PX;
      let anyLineHorizCulled = false;

      for (let viewLine = packStart; viewLine <= packEnd; viewLine++) {
        const text = snapshot.getViewLineContent(viewLine);
        if (!text) continue;

        const tokens = snapshot.getViewLineTokens(viewLine);
        const tokensLen = tokens ? tokens.length : 0;
        const lineY = (viewLine - 1) * lineHeight;
        let cursorX = gutterWidth;
        let col = 0;
        let tokenIdx = 0;

        if (isPrintableAsciiOrTab(text)) {
          const len = text.length;
          for (let i = 0; i < len; i++) {
            const code = text.charCodeAt(i);
            if (code === 32) {
              cursorX += spaceWidth;
              col++;
              continue;
            }
            if (code === 9) {
              const spaces = tabSize - (col % tabSize);
              cursorX += spaceWidth * spaces;
              col += spaces;
              continue;
            }
            if (cursorX > cullMaxX) {
              anyLineHorizCulled = true;
              break;
            }

            const entry = this.atlas.getAsciiGlyph(code);
            const adv = entry.advance || charWidth;
            col++;

            if (cursorX + adv < cullMinX) {
              anyLineHorizCulled = true;
              cursorX += adv;
              continue;
            }

            let color = COLOR_FG;
            if (tokensLen > 0) {
              while (tokenIdx < tokensLen && tokens![tokenIdx].endIndex <= i) {
                tokenIdx++;
              }
              if (tokenIdx < tokensLen) {
                const tok = tokens![tokenIdx];
                if (i >= tok.startIndex && i < tok.endIndex) {
                  color = TOKEN_COLORS[tok.type] ?? COLOR_FG;
                }
              }
            }

            if (entry.cssW > 0 && entry.cssH > 0) {
              this.contentGlyphBuffer.pushGlyph(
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
            cursorX += adv;
          }
        } else {
          forEachGrapheme(text, (grapheme, startOffset) => {
            if (grapheme === ' ') {
              cursorX += spaceWidth;
              col++;
              return;
            }
            if (grapheme === '\t') {
              const spaces = tabSize - (col % tabSize);
              cursorX += spaceWidth * spaces;
              col += spaces;
              return;
            }
            if (cursorX > cullMaxX) {
              anyLineHorizCulled = true;
              return;
            }

            const entry = this.atlas.getGlyph(grapheme);
            const adv = entry.advance || charWidth;
            col++;

            if (cursorX + adv < cullMinX) {
              anyLineHorizCulled = true;
              cursorX += adv;
              return;
            }

            let color = COLOR_FG;
            if (tokensLen > 0) {
              while (tokenIdx < tokensLen && tokens![tokenIdx].endIndex <= startOffset) {
                tokenIdx++;
              }
              if (tokenIdx < tokensLen) {
                const tok = tokens![tokenIdx];
                if (startOffset >= tok.startIndex && startOffset < tok.endIndex) {
                  color = TOKEN_COLORS[tok.type] ?? COLOR_FG;
                }
              }
            }

            if (entry.cssW > 0 && entry.cssH > 0) {
              this.contentGlyphBuffer.pushGlyph(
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
            cursorX += adv;
          });
        }
      }

      // 2. Gutter Background Rect (only rebuild if dimensions changed)
      if (this.cachedGutterRectW !== gutterWidth || this.cachedGutterRectH !== viewportHeight) {
        this.gutterRectBuffer.reset();
        this.gutterRectBuffer.pushRect(0, 0, gutterWidth, viewportHeight, COLOR_GUTTER_BG);
        this.cachedGutterRectW = gutterWidth;
        this.cachedGutterRectH = viewportHeight;
      }

      // 3. Gutter Glyphs (line numbers for overscan window, zero array allocations)
      this.gutterGlyphBuffer.reset();
      this.gutterLinePackMap.clear();
      const rightEdge = gutterWidth - 12;
      for (let viewLine = packStart; viewLine <= packEnd; viewLine++) {
        if (!snapshot.isFirstWrappedSegment(viewLine)) continue;
        const modelLine = snapshot.getModelLineNumber(viewLine);
        const label = String(modelLine);
        const isActive = modelLine === snapshot.activeModelLine;
        const color = isActive ? COLOR_GUTTER_ACTIVE_FG : COLOR_GUTTER_FG;
        const lineY = (viewLine - 1) * lineHeight;

        let totalW = 0;
        for (let i = 0; i < label.length; i++) {
          const e = this.atlas.getAsciiGlyph(label.charCodeAt(i));
          totalW += e.advance || charWidth;
        }

        const glyphStart = this.gutterGlyphBuffer.count;
        let gx = rightEdge - totalW;
        for (let i = 0; i < label.length; i++) {
          const e = this.atlas.getAsciiGlyph(label.charCodeAt(i));
          if (e.cssW > 0 && e.cssH > 0) {
            this.gutterGlyphBuffer.pushGlyph(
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
          gx += e.advance || charWidth;
        }
        const glyphCount = this.gutterGlyphBuffer.count - glyphStart;
        if (glyphCount > 0) {
          this.gutterLinePackMap.set(modelLine, glyphStart * 1024 + glyphCount);
        }
      }

      this.cachedStartLine = packStart;
      this.cachedEndLine = packEnd;
      this.cachedGutterWidth = gutterWidth;
      this.cachedViewportWidth = viewportWidth;
      this.cachedViewportHeight = viewportHeight;
      this.cachedLineHeight = lineHeight;
      this.cachedCharWidth = charWidth;
      this.cachedSpaceWidth = spaceWidth;
      this.cachedTabSize = tabSize;
      this.cachedContentVersion = snapshot.contentVersion;
      this.cachedActiveModelLine = snapshot.activeModelLine;
      this.cachedHasHorizCull = anyLineHorizCulled;
      this.cachedHorizMinScrollLeft =
        scrollLeft - WebGL2ViewRenderer.HORIZ_OVERSCAN_PX + WebGL2ViewRenderer.HORIZ_MARGIN_PX;
      this.cachedHorizMaxScrollRight =
        scrollLeft + viewportWidth + WebGL2ViewRenderer.HORIZ_OVERSCAN_PX - WebGL2ViewRenderer.HORIZ_MARGIN_PX;
    } else if (snapshot.activeModelLine !== this.cachedActiveModelLine) {
      // Static text cache hit, only active gutter line number color changed
      this.recolorGutterModelLine(this.cachedActiveModelLine, COLOR_GUTTER_FG);
      this.recolorGutterModelLine(snapshot.activeModelLine, COLOR_GUTTER_ACTIVE_FG);
      this.cachedActiveModelLine = snapshot.activeModelLine;
    }

    // 4. Dynamic Overlays (active line, selection, cursor)
    this.syncOverlayRects(snapshot, this.cachedStartLine, this.cachedEndLine);

    const atlasBytes = this.backend.syncAtlas(this.atlas);
    const stats = this.submitPasses(snapshot);

    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const frameTimeMs = Math.max(0.01, t1 - t0);
    this.recordFrameTiming(t1, frameTimeMs);
    this.emitTelemetry(frameTimeMs, stats.drawCalls, stats.uploadedBytes + atlasBytes);
  }

  private submitPasses(snapshot: WebGL2RenderSnapshot): { drawCalls: number; uploadedBytes: number } {
    const { viewportWidth, viewportHeight, scrollLeft, scrollTop, gutterWidth } = snapshot;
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

    const passes: WebGL2DrawPass[] = [
      {
        kind: 'rect',
        buffer: this.overlayRectBuffer,
        first: 0,
        count: this.overlayRectBuffer.count,
        offsetX: scrollLeft,
        offsetY: scrollTop,
        clip: contentClip,
      },
      {
        kind: 'glyph',
        buffer: this.contentGlyphBuffer,
        first: 0,
        count: this.contentGlyphBuffer.count,
        offsetX: scrollLeft,
        offsetY: scrollTop,
        clip: contentClip,
      },
      {
        kind: 'rect',
        buffer: this.gutterRectBuffer,
        first: 0,
        count: this.gutterRectBuffer.count,
        offsetX: 0,
        offsetY: 0,
        clip: gutterClip,
      },
      {
        kind: 'glyph',
        buffer: this.gutterGlyphBuffer,
        first: 0,
        count: this.gutterGlyphBuffer.count,
        offsetX: 0,
        offsetY: scrollTop,
        clip: gutterClip,
      },
    ];

    return this.backend.render(COLOR_BG, passes);
  }

  private recordFrameTiming(t1: number, _frameTimeMs: number): void {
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
  }

  private emitTelemetry(frameTimeMs: number, drawCalls: number, uploadedBytes: number): void {
    this.onTelemetry?.({
      status: this.status,
      error: this.errorMessage,
      fps: Math.round(this.smoothedFps),
      frameTimeMs: Number(frameTimeMs.toFixed(2)),
      drawCalls,
      uploadedBytes,
      rectInstances: this.overlayRectBuffer.count + this.gutterRectBuffer.count,
      glyphInstances: this.contentGlyphBuffer.count + this.gutterGlyphBuffer.count,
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
