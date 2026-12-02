import { describe, it, expect, afterEach, vi } from 'vitest';
import { InstanceBuffer } from '../../src/view/wgpu/InstanceBuffer';
import { GlyphAtlas, ShelfPacker, forEachGrapheme } from '../../src/view/wgpu/GlyphAtlas';
import { WebGPUBackend } from '../../src/view/wgpu/WebGPUBackend';
import { WebGPUViewRenderer, type WgpuRenderSnapshot, type WgpuTelemetry } from '../../src/view/wgpu/WebGPUViewRenderer';
import { packColor, unpackColorToClear } from '../../src/view/wgpu/wgpuTypes';

interface MockGpuLog {
  atlasUploads: Array<{ origin: number[]; size: number[] }>;
  writeBufferCalls: Array<{ byteOffset: number; byteLength: number }>;
  draws: Array<{ instanceCount: number; firstInstance: number }>;
}

function createWgpuTestEnv() {
  const origDoc = (globalThis as any).document;
  const origWin = (globalThis as any).window;
  const origOffscreen = (globalThis as any).OffscreenCanvas;
  const origNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const log: MockGpuLog = {
    atlasUploads: [],
    writeBufferCalls: [],
    draws: [],
  };

  class MockCtx {
    font = '14px monospace';
    textBaseline = 'alphabetic';
    fillStyle = '#ffffff';
    clearRect() {}
    save() {}
    restore() {}
    scale() {}
    beginPath() {}
    rect() {}
    clip() {}
    fillText() {}
    measureText(text: string) {
      return {
        width: text.length * 8,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: text.length * 8,
        actualBoundingBoxAscent: 11,
        actualBoundingBoxDescent: 3,
        fontBoundingBoxAscent: 11,
        fontBoundingBoxDescent: 3,
      };
    }
  }

  class MockCanvas {
    width = 2048;
    height = 2048;
    className = '';
    style: Record<string, string> = {};
    private ctx2d = new MockCtx();
    private webgpuCtx: any = null;
    getContext(type: string) {
      if (type === '2d') return this.ctx2d;
      if (type === 'webgpu') {
        if (!this.webgpuCtx) {
          const tex = { createView: () => ({}), destroy: () => {} };
          this.webgpuCtx = {
            configure: () => {},
            getCurrentTexture: () => tex,
          };
        }
        return this.webgpuCtx;
      }
      return null;
    }
    remove() {}
  }

  const device = {
    limits: { maxTextureDimension2D: 8192 },
    lost: new Promise(() => {}),
    queue: {
      writeBuffer: (_buf: unknown, byteOffset: number, data: ArrayBufferView, _dataOffset?: number, size?: number) => {
        const byteLength =
          size !== undefined ? size * (data as Uint32Array).BYTES_PER_ELEMENT : data.byteLength;
        log.writeBufferCalls.push({ byteOffset, byteLength });
      },
      writeTexture: () => {},
      copyExternalImageToTexture: (src: { origin?: number[] }, _dst: unknown, copySize: number[]) => {
        log.atlasUploads.push({ origin: src.origin ?? [0, 0], size: copySize });
      },
      submit: () => {},
    },
    createShaderModule: () => ({}),
    createBuffer: (desc: { size: number }) => ({ size: desc.size, destroy: () => {} }),
    createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        setScissorRect: () => {},
        draw: (_v: number, instanceCount = 1, _fv = 0, firstInstance = 0) => {
          log.draws.push({ instanceCount, firstInstance });
        },
        end: () => {},
      }),
      finish: () => ({}),
    }),
    destroy: () => {},
  };

  (globalThis as any).OffscreenCanvas = MockCanvas;
  (globalThis as any).document = { createElement: () => new MockCanvas() };
  (globalThis as any).window = { devicePixelRatio: 1 };
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      gpu: {
        requestAdapter: async () => ({ requestDevice: async () => device }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
    configurable: true,
  });

  const restore = () => {
    (globalThis as any).document = origDoc;
    (globalThis as any).window = origWin;
    (globalThis as any).OffscreenCanvas = origOffscreen;
    if (origNavDesc) {
      Object.defineProperty(globalThis, 'navigator', origNavDesc);
    }
  };

  return { log, restore };
}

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

describe('WebGPU (wgpu) Performance Upgrades', () => {
  let restoreEnv: (() => void) | null = null;

  afterEach(() => {
    vi.useRealTimers();
    restoreEnv?.();
    restoreEnv = null;
  });

  it('GlyphAtlas tracks minimal dirty sub-rect and provides O(1) ASCII cache', () => {
    const env = createWgpuTestEnv();
    restoreEnv = env.restore;

    const atlas = new GlyphAtlas(2048, 1);
    // Initial atlas clear is full-dirty; consume it
    const initial = atlas.consumeDirtyRect();
    expect(initial).toEqual({ x: 0, y: 0, w: 2048, h: 2048 });
    expect(atlas.dirty).toBe(false);
    expect(atlas.consumeDirtyRect()).toBeNull();

    // Rasterize a single new ASCII glyph via getAsciiGlyph
    const g1 = atlas.getAsciiGlyph('A'.charCodeAt(0));
    const g2 = atlas.getGlyph('A');
    expect(g1).toBe(g2);
    expect(atlas.glyphCount).toBe(1);

    const rect = atlas.consumeDirtyRect();
    expect(rect).not.toBeNull();
    expect(rect!.w).toBeLessThan(64);
    expect(rect!.h).toBeLessThan(64);
    expect(atlas.dirty).toBe(false);
  });

  it('WebGPUBackend.syncAtlas uploads only the dirty sub-rectangle instead of full 16MB texture', async () => {
    const env = createWgpuTestEnv();
    restoreEnv = env.restore;

    const backend = new WebGPUBackend();
    const canvas = (globalThis as any).document.createElement('canvas');
    await backend.init(canvas);

    const atlas = new GlyphAtlas(2048, 1);
    const firstBytes = backend.syncAtlas(atlas);
    expect(firstBytes).toBe(2048 * 2048 * 4);

    env.log.atlasUploads.length = 0;
    atlas.getGlyph('λ');
    const deltaBytes = backend.syncAtlas(atlas);
    expect(deltaBytes).toBeGreaterThan(0);
    expect(deltaBytes).toBeLessThan(4096); // ~few hundred bytes vs 16MB
    expect(env.log.atlasUploads).toHaveLength(1);
    expect(env.log.atlasUploads[0].size[0]).toBeLessThan(64);
    expect(env.log.atlasUploads[0].size[1]).toBeLessThan(64);

    // No-op when clean
    expect(backend.syncAtlas(atlas)).toBe(0);
    backend.destroy();
  });

  it('WebGPUViewRenderer reuses static glyph buffers across caret moves & cursor blinks', async () => {
    vi.useFakeTimers();
    const env = createWgpuTestEnv();
    restoreEnv = env.restore;

    let telemetry: WgpuTelemetry | null = null;
    const renderer = new WebGPUViewRenderer((t) => {
      telemetry = t;
    });
    await renderer.init();

    const lineText = 'const answer = compute(42, "hello");';
    const makeSnap = (overrides: Partial<WgpuRenderSnapshot> = {}): WgpuRenderSnapshot => ({
      viewportWidth: 800,
      viewportHeight: 600,
      scrollLeft: 0,
      scrollTop: 0,
      gutterWidth: 68,
      lineHeight: 21,
      charWidth: 8,
      spaceWidth: 8,
      tabSize: 4,
      fontFamily: 'monospace',
      fontSize: 14,
      startViewLine: 1,
      endViewLine: 25,
      totalViewLines: 100,
      scrollOnly: false,
      contentVersion: 1,
      getViewLineContent: () => lineText,
      getViewLineTokens: () => [{ startIndex: 0, endIndex: 5, type: 'keyword' }],
      getModelLineNumber: (vl) => vl,
      isFirstWrappedSegment: () => true,
      activeViewLine: 2,
      activeModelLine: 2,
      isFocused: true,
      cursorViewLine: 2,
      cursorPixelLeft: 16,
      selectionRects: [],
      ...overrides,
    });

    // Initial render builds content + gutter + overlay + full atlas
    renderer.render(makeSnap());
    expect(telemetry!.glyphInstances).toBeGreaterThan(500);

    // Move cursor to another line with same contentVersion (scrollOnly: false)
    env.log.atlasUploads.length = 0;
    env.log.writeBufferCalls.length = 0;
    renderer.render(
      makeSnap({
        activeViewLine: 5,
        activeModelLine: 5,
        cursorViewLine: 5,
        cursorPixelLeft: 48,
      })
    );
    // Content glyph buffer (~30KB+) must NOT be re-uploaded; only tiny overlay + gutter active line delta
    expect(env.log.atlasUploads).toHaveLength(0);
    expect(telemetry!.uploadedBytes).toBeLessThan(2048);

    // Cursor blink timer tick must ONLY touch overlayRectBuffer (<= 3 rects = 60 bytes)
    env.log.writeBufferCalls.length = 0;
    vi.advanceTimersByTime(530);
    expect(telemetry!.uploadedBytes).toBeLessThanOrEqual(60);

    // Pure scroll inside overscan window uploads 0 bytes when cursor doesn't move
    renderer.render(makeSnap({ scrollOnly: true, startViewLine: 2, endViewLine: 26, scrollTop: 21 }));
    // Second scroll frame inside same overscan: only 3 scrollY uniform writes (48 bytes), 0 vertex/atlas bytes
    renderer.render(makeSnap({ scrollOnly: true, startViewLine: 3, endViewLine: 27, scrollTop: 42 }));
    expect(telemetry!.uploadedBytes).toBe(48);

    renderer.destroy();
  });

  it('WebGPUViewRenderer horizontally culls huge lines and aligns tabSize stops', async () => {
    const env = createWgpuTestEnv();
    restoreEnv = env.restore;

    let telemetry: WgpuTelemetry | null = null;
    const renderer = new WebGPUViewRenderer((t) => {
      telemetry = t;
    });
    await renderer.init();

    const hugeLine = 'abcdefghij'.repeat(1000); // 10,000 chars on 1 line
    renderer.render({
      viewportWidth: 800,
      viewportHeight: 100,
      scrollLeft: 4000,
      scrollTop: 0,
      gutterWidth: 68,
      lineHeight: 21,
      charWidth: 8,
      spaceWidth: 8,
      tabSize: 4,
      fontFamily: 'monospace',
      fontSize: 14,
      startViewLine: 1,
      endViewLine: 1,
      totalViewLines: 1,
      scrollOnly: false,
      contentVersion: 1,
      getViewLineContent: () => hugeLine,
      getViewLineTokens: () => undefined,
      getModelLineNumber: () => 1,
      isFirstWrappedSegment: () => true,
      activeViewLine: 1,
      activeModelLine: 1,
      isFocused: true,
      cursorViewLine: 1,
      cursorPixelLeft: 4000,
      selectionRects: [],
    });

    // Only ~220 chars around [4000-512, 4000+800+512] + gutter '1' should be emitted, nowhere near 10,000
    expect(telemetry!.glyphInstances).toBeLessThan(300);

    // Verify tabSize=4 alignment: "a\tb" places 'b' at column 4 (offset 4 * 8 = 32px after gutter)
    renderer.render({
      viewportWidth: 800,
      viewportHeight: 100,
      scrollLeft: 0,
      scrollTop: 0,
      gutterWidth: 68,
      lineHeight: 21,
      charWidth: 8,
      spaceWidth: 8,
      tabSize: 4,
      fontFamily: 'monospace',
      fontSize: 14,
      startViewLine: 1,
      endViewLine: 1,
      totalViewLines: 1,
      scrollOnly: false,
      contentVersion: 2,
      getViewLineContent: () => 'a\tb',
      getViewLineTokens: () => undefined,
      getModelLineNumber: () => 1,
      isFirstWrappedSegment: () => true,
      activeViewLine: 1,
      activeModelLine: 1,
      isFocused: false,
      cursorViewLine: 1,
      cursorPixelLeft: 0,
      selectionRects: [],
    });
    const contentBuf = (renderer as any).contentGlyphBuffer as InstanceBuffer;
    // Glyph 0 is 'a' at x = 68 + ox (-2), Glyph 1 is 'b' at x = 68 + 4*8 + ox (-2) = 98
    expect(contentBuf.f32[0]).toBe(66);
    expect(contentBuf.f32[10]).toBe(98);

    renderer.destroy();
  });
});
