/**
 * Color helpers and draw-pass types for Mythic Editor's WebGL2 renderer.
 */

import type { InstanceBuffer } from './InstanceBuffer';

export interface ScissorClip {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WebGL2DrawPass {
  kind: 'rect' | 'glyph';
  buffer: InstanceBuffer;
  first: number;
  count: number;
  offsetX: number;
  offsetY: number;
  clip?: ScissorClip | null;
}

export interface WebGL2FrameStats {
  drawCalls: number;
  uploadedBytes: number;
}

/** Pack CSS hex/rgb(a) color into 0xAABBGGRR little-endian uint32 for WebGL2 normalized RGBA8 attributes. */
export function packColor(color: string, fallback = 0xffabb2bf): number {
  const c = color.trim();
  if (c.startsWith('#')) {
    const hex = c.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 0xff;
      return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
    }
  }
  const m = c.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (m) {
    const r = Math.max(0, Math.min(255, Math.round(Number(m[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(m[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(m[3]))));
    const a = m[4] !== undefined ? Math.max(0, Math.min(255, Math.round(Number(m[4]) * 255))) : 255;
    return ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return fallback >>> 0;
}

export function unpackColorToClear(packed: number): { r: number; g: number; b: number; a: number } {
  return {
    r: (packed & 0xff) / 255,
    g: ((packed >>> 8) & 0xff) / 255,
    b: ((packed >>> 16) & 0xff) / 255,
    a: ((packed >>> 24) & 0xff) / 255,
  };
}
