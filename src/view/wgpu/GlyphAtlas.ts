/**
 * Dynamic Shelf-Packed Glyph Atlas for WebGPU.
 * Rasterizes grapheme clusters (ASCII, Unicode, Devanagari, Emoji) at devicePixelRatio
 * into a 2D texture atlas with dirty-upload tracking.
 */

export interface GlyphEntry {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** CSS pixel width of rasterized slot. */
  readonly cssW: number;
  /** CSS pixel height of rasterized slot. */
  readonly cssH: number;
  /** CSS X offset from cell origin. */
  readonly ox: number;
  /** CSS Y offset from cell top. */
  readonly oy: number;
  /** Advance width in CSS pixels. */
  readonly advance: number;
  /** True for color glyphs (emoji) that should not be tinted. */
  readonly colored: boolean;
}

export const EMPTY_GLYPH: GlyphEntry = {
  u0: 0,
  v0: 0,
  u1: 0,
  v1: 0,
  cssW: 0,
  cssH: 0,
  ox: 0,
  oy: 0,
  advance: 0,
  colored: false,
};

interface Shelf {
  y: number;
  height: number;
  x: number;
}

/** Pure shelf-packing allocator (testable without DOM/Canvas). */
export class ShelfPacker {
  private shelves: Shelf[] = [];
  private nextY = 1; // 1px top padding
  private usedPixels = 0;

  constructor(public readonly width: number, public readonly height: number, private readonly padding = 1) {}

  alloc(w: number, h: number): { x: number; y: number } | null {
    if (w <= 0 || h <= 0 || w + this.padding * 2 > this.width || h + this.padding * 2 > this.height) {
      return null;
    }

    // Best-fit existing shelf with enough height & width
    let bestShelf: Shelf | null = null;
    for (const shelf of this.shelves) {
      if (shelf.height >= h && shelf.height <= h * 1.5 + 4 && shelf.x + w + this.padding <= this.width) {
        if (!bestShelf || shelf.height < bestShelf.height) {
          bestShelf = shelf;
        }
      }
    }

    if (bestShelf) {
      const x = bestShelf.x;
      const y = bestShelf.y;
      bestShelf.x += w + this.padding;
      this.usedPixels += w * h;
      return { x, y };
    }

    // Open a new shelf
    if (this.nextY + h + this.padding <= this.height) {
      const shelf: Shelf = {
        y: this.nextY,
        height: h,
        x: 1 + w + this.padding,
      };
      this.shelves.push(shelf);
      this.nextY += h + this.padding;
      this.usedPixels += w * h;
      return { x: 1, y: shelf.y };
    }

    return null;
  }

  get occupancy(): number {
    return this.usedPixels / (this.width * this.height);
  }

  reset(): void {
    this.shelves = [];
    this.nextY = 1;
    this.usedPixels = 0;
  }
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}]/u;

type SegmenterLike = { segment(input: string): Iterable<{ segment: string; index: number }> };

const graphemeSegmenter: SegmenterLike | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new (Intl as unknown as { Segmenter: new (loc?: string, opts?: { granularity: string }) => SegmenterLike }).Segmenter(
        undefined,
        { granularity: 'grapheme' }
      )
    : null;

const NON_ASCII_OR_CTRL_RE = /[^\x20-\x7e\t]/;

/** Iterate over grapheme clusters in a string with their UTF-16 start/end offsets. */
export function forEachGrapheme(
  text: string,
  cb: (grapheme: string, startOffset: number, endOffset: number) => void
): void {
  if (!text) return;
  // Fast-path: pure printable ASCII + tab requires no Intl.Segmenter allocations
  if (!NON_ASCII_OR_CTRL_RE.test(text)) {
    for (let i = 0; i < text.length; i++) {
      cb(text[i], i, i + 1);
    }
    return;
  }
  if (graphemeSegmenter) {
    let prevStart = -1;
    let prevSeg = '';
    for (const part of graphemeSegmenter.segment(text)) {
      if (prevStart >= 0) {
        cb(prevSeg, prevStart, part.index);
      }
      prevStart = part.index;
      prevSeg = part.segment;
    }
    if (prevStart >= 0) {
      cb(prevSeg, prevStart, text.length);
    }
    return;
  }
  // Fallback: surrogate-pair safe iteration
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    const step = code >= 0xd800 && code <= 0xdbff && i + 1 < text.length ? 2 : 1;
    cb(text.slice(i, i + step), i, i + step);
    i += step;
  }
}

export class GlyphAtlas {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private packer: ShelfPacker;
  private cache = new Map<string, GlyphEntry>();
  private fontAscent = 11;
  private fontDescent = 3;
  private fontBaselineFromLineTop = 15;

  /** Dirty flag: true when new glyphs were rasterized since last GPU upload. */
  dirty = true;
  /** Incremented whenever the atlas is cleared/resized. */
  epoch = 1;

  constructor(
    public readonly size = 2048,
    public dpr = 1,
    public fontFamily = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    public fontSize = 14,
    public lineHeight = 21
  ) {
    if (typeof OffscreenCanvas !== 'undefined') {
      this.canvas = new OffscreenCanvas(size, size);
    } else {
      const el = document.createElement('canvas');
      el.width = size;
      el.height = size;
      this.canvas = el;
    }
    const ctx = this.canvas.getContext('2d', { willReadFrequently: false }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) {
      throw new Error('Failed to create 2D context for GlyphAtlas');
    }
    this.ctx = ctx;
    this.packer = new ShelfPacker(size, size, 2);
    this.measureFontBaseline();
  }

  private measureFontBaseline(): void {
    const fontStr = `${this.fontSize}px ${this.fontFamily}`;
    this.ctx.font = fontStr;
    this.ctx.textBaseline = 'alphabetic';
    const ref = this.ctx.measureText('Mg');
    this.fontAscent = ref.fontBoundingBoxAscent || ref.actualBoundingBoxAscent || this.fontSize * 0.8;
    this.fontDescent = ref.fontBoundingBoxDescent || ref.actualBoundingBoxDescent || this.fontSize * 0.25;
    // Shared baseline position from line top, snapped to device pixels for crispness
    const rawBaseline = (this.lineHeight + this.fontAscent - this.fontDescent) * 0.5;
    this.fontBaselineFromLineTop = Math.round(rawBaseline * this.dpr) / this.dpr;
  }

  get glyphCount(): number {
    return this.cache.size;
  }

  get occupancy(): number {
    return this.packer.occupancy;
  }

  configure(dpr: number, fontFamily: string, fontSize: number, lineHeight: number): boolean {
    if (
      this.dpr === dpr &&
      this.fontFamily === fontFamily &&
      this.fontSize === fontSize &&
      this.lineHeight === lineHeight
    ) {
      return false;
    }
    this.dpr = dpr;
    this.fontFamily = fontFamily;
    this.fontSize = fontSize;
    this.lineHeight = lineHeight;
    this.measureFontBaseline();
    this.clear();
    return true;
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.size, this.size);
    this.packer.reset();
    this.cache.clear();
    this.dirty = true;
    this.epoch++;
  }

  getGlyph(text: string, bold = false, italic = false): GlyphEntry {
    if (!text || text === ' ' || text === '\t' || text === '\r' || text === '\n') {
      return EMPTY_GLYPH;
    }

    const styleKey = (bold ? 1 : 0) | (italic ? 2 : 0);
    const key = `${styleKey}:${text}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const entry = this.rasterize(text, bold, italic);
    this.cache.set(key, entry);
    return entry;
  }

  private rasterize(text: string, bold: boolean, italic: boolean): GlyphEntry {
    const dpr = this.dpr;
    const fontStr = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${this.fontSize}px ${this.fontFamily}`;
    this.ctx.font = fontStr;
    this.ctx.textBaseline = 'alphabetic';

    const metrics = this.ctx.measureText(text);
    const advance = metrics.width || this.fontSize * 0.6;
    const colored = EMOJI_RE.test(text);

    // Compute tight bounding box in CSS pixels with 2px safety margin
    const left = Math.max(0, metrics.actualBoundingBoxLeft ?? 0);
    const right = Math.max(advance, metrics.actualBoundingBoxRight ?? advance);
    const ascent = Math.max(this.fontAscent, metrics.actualBoundingBoxAscent ?? this.fontAscent);
    const descent = Math.max(this.fontDescent, metrics.actualBoundingBoxDescent ?? this.fontDescent);

    const padCss = 2;
    const cssW = Math.ceil(left + right + padCss * 2);
    const cssH = Math.ceil(ascent + descent + padCss * 2);

    const texW = Math.max(1, Math.ceil(cssW * dpr));
    const texH = Math.max(1, Math.ceil(cssH * dpr));

    let slot = this.packer.alloc(texW, texH);
    if (!slot) {
      // Atlas full: reset and re-pack
      this.clear();
      slot = this.packer.alloc(texW, texH);
      if (!slot) return EMPTY_GLYPH;
    }

    // Place every glyph on the shared font baseline so glyphs never bounce vertically
    const baselineInSlotCss = Math.round((padCss + ascent) * dpr) / dpr;
    const drawX = slot.x / dpr + left + padCss;
    const drawY = slot.y / dpr + baselineInSlotCss;

    this.ctx.save();
    this.ctx.scale(dpr, dpr);
    this.ctx.beginPath();
    this.ctx.rect(slot.x / dpr, slot.y / dpr, texW / dpr, texH / dpr);
    this.ctx.clip();
    this.ctx.font = fontStr;
    this.ctx.textBaseline = 'alphabetic';
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillText(text, drawX, drawY);
    this.ctx.restore();

    this.dirty = true;

    const inv = 1 / this.size;
    return {
      u0: slot.x * inv,
      v0: slot.y * inv,
      u1: (slot.x + texW) * inv,
      v1: (slot.y + texH) * inv,
      cssW: texW / dpr,
      cssH: texH / dpr,
      ox: -(left + padCss),
      oy: this.fontBaselineFromLineTop - baselineInSlotCss,
      advance,
      colored,
    };
  }
}
