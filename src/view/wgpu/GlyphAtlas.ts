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

export interface AtlasDirtyRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

const ASCII_CHARS: readonly string[] = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));

const NON_ASCII_OR_CTRL_RE = /[^\x20-\x7e\t]/;

/** Returns true when `text` contains only printable ASCII (0x20..0x7E) or tabs. */
export function isPrintableAsciiOrTab(text: string): boolean {
  return !NON_ASCII_OR_CTRL_RE.test(text);
}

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
  private asciiCache: Array<GlyphEntry | undefined> = new Array(128 * 4);
  private fontAscent = 11;
  private fontDescent = 3;
  private fontBaselineFromLineTop = 15;

  private dirtyMinX = 0;
  private dirtyMinY = 0;
  private dirtyMaxX: number;
  private dirtyMaxY: number;

  /** Incremented whenever the atlas is cleared/resized. */
  epoch = 1;

  constructor(
    public readonly size = 2048,
    public dpr = 1,
    public fontFamily = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
    public fontSize = 14,
    public lineHeight = 21
  ) {
    this.dirtyMaxX = size;
    this.dirtyMaxY = size;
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

  /** Dirty flag: true when new glyphs were rasterized or atlas cleared since last GPU upload. */
  get dirty(): boolean {
    return this.dirtyMaxX > this.dirtyMinX && this.dirtyMaxY > this.dirtyMinY;
  }

  set dirty(value: boolean) {
    if (value) {
      this.dirtyMinX = 0;
      this.dirtyMinY = 0;
      this.dirtyMaxX = this.size;
      this.dirtyMaxY = this.size;
    } else {
      this.dirtyMinX = this.size;
      this.dirtyMinY = this.size;
      this.dirtyMaxX = 0;
      this.dirtyMaxY = 0;
    }
  }

  /** Consume and reset the minimal dirty atlas rectangle since the last GPU upload. */
  consumeDirtyRect(): AtlasDirtyRect | null {
    if (!this.dirty) return null;
    const x = Math.max(0, Math.floor(this.dirtyMinX));
    const y = Math.max(0, Math.floor(this.dirtyMinY));
    const maxX = Math.min(this.size, Math.ceil(this.dirtyMaxX));
    const maxY = Math.min(this.size, Math.ceil(this.dirtyMaxY));
    this.dirtyMinX = this.size;
    this.dirtyMinY = this.size;
    this.dirtyMaxX = 0;
    this.dirtyMaxY = 0;
    const w = maxX - x;
    const h = maxY - y;
    if (w <= 0 || h <= 0) return null;
    return { x, y, w, h };
  }

  private markDirtyRect(x: number, y: number, w: number, h: number): void {
    if (x < this.dirtyMinX) this.dirtyMinX = x;
    if (y < this.dirtyMinY) this.dirtyMinY = y;
    if (x + w > this.dirtyMaxX) this.dirtyMaxX = x + w;
    if (y + h > this.dirtyMaxY) this.dirtyMaxY = y + h;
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
    this.asciiCache.fill(undefined);
    this.dirty = true;
    this.epoch++;
  }

  /** Fast O(1) array-indexed lookup for printable ASCII code points (no string/Map overhead). */
  getAsciiGlyph(charCode: number, bold = false, italic = false): GlyphEntry {
    if (charCode <= 32 || charCode >= 127) {
      return EMPTY_GLYPH;
    }
    const styleKey = (bold ? 1 : 0) | (italic ? 2 : 0);
    const idx = (styleKey << 7) | charCode;
    const cached = this.asciiCache[idx];
    if (cached !== undefined) return cached;

    const ch = ASCII_CHARS[charCode];
    const entry = this.rasterize(ch, bold, italic);
    this.asciiCache[idx] = entry;
    this.cache.set(`${styleKey}:${ch}`, entry);
    return entry;
  }

  getGlyph(text: string, bold = false, italic = false): GlyphEntry {
    if (!text) return EMPTY_GLYPH;
    if (text.length === 1) {
      const code = text.charCodeAt(0);
      if (code < 128) {
        return this.getAsciiGlyph(code, bold, italic);
      }
    }
    if (text === '\r' || text === '\n') {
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

    this.markDirtyRect(slot.x, slot.y, texW, texH);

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
