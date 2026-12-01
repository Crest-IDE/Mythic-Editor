import { describe, it, expect } from 'vitest';
import { InstanceBuffer } from '../../src/view/wgpu/InstanceBuffer';
import { ShelfPacker, forEachGrapheme } from '../../src/view/wgpu/GlyphAtlas';
import { packColor, unpackColorToClear } from '../../src/view/wgpu/wgpuTypes';

describe('WebGPU (wgpu) Core Primitives', () => {
  it('InstanceBuffer grows dynamically and tracks dirtyFrom', () => {
    const buf = new InstanceBuffer(5, 2);
    expect(buf.capacity).toBe(2);
    buf.pushRect(10, 20, 30, 40, 0xff112233);
    buf.pushRect(50, 60, 70, 80, 0xff445566);
    expect(buf.count).toBe(2);
    expect(buf.dirtyFrom).toBe(0);

    buf.markClean();
    expect(buf.dirtyFrom).toBe(2);

    // Trigger resize beyond initial capacity
    buf.pushRect(1, 2, 3, 4, 0xffffffff);
    expect(buf.count).toBe(3);
    expect(buf.capacity).toBeGreaterThanOrEqual(4);
    expect(buf.dirtyFrom).toBe(2);
    expect(buf.f32[0]).toBe(10);
    expect(buf.u32[4]).toBe(0xff112233);
    expect(buf.f32[10]).toBe(1);
  });

  it('ShelfPacker packs slots without overlap and reports occupancy', () => {
    const packer = new ShelfPacker(64, 64, 1);
    const a = packer.alloc(20, 16);
    const b = packer.alloc(20, 16);
    const c = packer.alloc(30, 16); // wraps to next shelf

    expect(a).toEqual({ x: 1, y: 1 });
    expect(b).toEqual({ x: 22, y: 1 });
    expect(c).toEqual({ x: 1, y: 18 });
    expect(packer.occupancy).toBeGreaterThan(0);

    packer.reset();
    expect(packer.occupancy).toBe(0);
  });

  it('forEachGrapheme preserves surrogate pairs and emojis', () => {
    const clusters: Array<{ g: string; start: number; end: number }> = [];
    forEachGrapheme('a🚀b', (g, start, end) => clusters.push({ g, start, end }));
    expect(clusters).toEqual([
      { g: 'a', start: 0, end: 1 },
      { g: '🚀', start: 1, end: 3 },
      { g: 'b', start: 3, end: 4 },
    ]);
  });

  it('packColor & unpackColorToClear convert CSS hex/rgba accurately', () => {
    const packed = packColor('#528bff');
    const clear = unpackColorToClear(packed);
    expect(Math.round(clear.r * 255)).toBe(0x52);
    expect(Math.round(clear.g * 255)).toBe(0x8b);
    expect(Math.round(clear.b * 255)).toBe(0xff);
    expect(clear.a).toBe(1);

    const rgba = packColor('rgba(10, 20, 30, 0.5)');
    const clearRgba = unpackColorToClear(rgba);
    expect(Math.round(clearRgba.r * 255)).toBe(10);
    expect(Math.round(clearRgba.g * 255)).toBe(20);
    expect(Math.round(clearRgba.b * 255)).toBe(30);
    expect(clearRgba.a).toBeCloseTo(0.5, 1);
  });
});
