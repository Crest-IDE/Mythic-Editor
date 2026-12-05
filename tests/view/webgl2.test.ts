import { describe, it, expect, afterEach, vi } from 'vitest';
import { InstanceBuffer } from '../../src/view/webgl2/InstanceBuffer';
import { GlyphAtlas, ShelfPacker, forEachGrapheme } from '../../src/view/webgl2/GlyphAtlas';
import { WebGL2Backend } from '../../src/view/webgl2/WebGL2Backend';
import {
  WebGL2ViewRenderer,
  type WebGL2RenderSnapshot,
  type WebGL2Telemetry,
} from '../../src/view/webgl2/WebGL2ViewRenderer';
import { packColor, unpackColorToClear } from '../../src/view/webgl2/webgl2Types';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { EditorView } from '../../src/view/EditorView';

interface MockGlLog {
  atlasUploads: Array<{ x: number; y: number; w: number; h: number }>;
  bufferSubDataCalls: Array<{ byteOffset: number; byteLength: number }>;
  draws: Array<{ instanceCount: number }>;
  scissors: Array<{ x: number; y: number; w: number; h: number }>;
}

function createWebGL2TestEnv(options: { failWebGL2Context?: boolean } = {}) {
  const origDoc = (globalThis as any).document;
  const origWin = (globalThis as any).window;
  const origOffscreen = (globalThis as any).OffscreenCanvas;
  const origWebGL2 = (globalThis as any).WebGL2RenderingContext;

  const log: MockGlLog = {
    atlasUploads: [],
    bufferSubDataCalls: [],
    draws: [],
    scissors: [],
  };

  class MockCtx2D {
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

  let unpackSkipPixels = 0;
  let unpackSkipRows = 0;
  let unpackRowLength = 0;
  let listeners: Record<string, Array<(e: any) => void>> = {};

  const glMock: Record<string, any> = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_INT: 0x1405,
    FLOAT: 0x1406,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_SKIP_PIXELS: 0x0cf4,
    UNPACK_SKIP_ROWS: 0x0cf3,
    UNPACK_ROW_LENGTH: 0x0cf2,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    SCISSOR_TEST: 0x0c11,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLES: 0x0004,

    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},

    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    useProgram: () => {},
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),
    uniform1i: () => {},
    uniform4f: () => {},

    createBuffer: () => ({}),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: (_target: number, byteOffset: number, data: ArrayBufferView, _srcOffset?: number, length?: number) => {
      const byteLength =
        length !== undefined ? length * (data as Uint32Array).BYTES_PER_ELEMENT : data.byteLength;
      log.bufferSubDataCalls.push({ byteOffset, byteLength });
    },

    createVertexArray: () => ({}),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribIPointer: () => {},
    vertexAttribDivisor: () => {},

    createTexture: () => ({}),
    deleteTexture: () => {},
    activeTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    pixelStorei: (pname: number, param: number) => {
      if (pname === 0x0cf4) unpackSkipPixels = param;
      if (pname === 0x0cf3) unpackSkipRows = param;
      if (pname === 0x0cf2) unpackRowLength = param;
    },
    texImage2D: () => {},
    texSubImage2D: (
      _target: number,
      _level: number,
      xoffset: number,
      yoffset: number,
      widthOrFormat: number,
      heightOrType: number,
      ...rest: unknown[]
    ) => {
      // Overload with explicit (x, y, w, h, format, type, source) vs (x, y, format, type, source)
      if (rest.length >= 3) {
        log.atlasUploads.push({ x: xoffset, y: yoffset, w: widthOrFormat, h: heightOrType });
      } else {
        log.atlasUploads.push({
          x: xoffset,
          y: yoffset,
          w: unpackRowLength || 2048,
          h: 2048,
        });
      }
      void unpackSkipPixels;
      void unpackSkipRows;
    },

    enable: () => {},
    blendFuncSeparate: () => {},
    viewport: () => {},
    scissor: (x: number, y: number, w: number, h: number) => {
      log.scissors.push({ x, y, w, h });
    },
    clearColor: () => {},
    clear: () => {},
    drawArraysInstanced: (_mode: number, _first: number, _count: number, instanceCount: number) => {
      log.draws.push({ instanceCount });
    },
  };

  class MockClassList {
    private classes = new Set<string>();
    add(...tokens: string[]) {
      tokens.forEach((t) => this.classes.add(t));
    }
    remove(...tokens: string[]) {
      tokens.forEach((t) => this.classes.delete(t));
    }
    contains(token: string) {
      return this.classes.has(token);
    }
    toggle(token: string, force?: boolean) {
      if (force === true) {
        this.classes.add(token);
        return true;
      }
      if (force === false) {
        this.classes.delete(token);
        return false;
      }
      if (this.classes.has(token)) {
        this.classes.delete(token);
        return false;
      }
      this.classes.add(token);
      return true;
    }
  }

  class MockElement {
    width = 2048;
    height = 2048;
    className = '';
    style: Record<string, string> = {};
    clientWidth = 800;
    clientHeight = 600;
    scrollTop = 0;
    scrollLeft = 0;
    readOnly = false;
    value = '';
    childNodes: MockElement[] = [];
    parentNode: MockElement | null = null;
    textContent = '';
    classList = new MockClassList();
    private ctx2d = new MockCtx2D();

    getContext(type: string) {
      if (type === '2d') return this.ctx2d;
      if (type === 'webgl2') return options.failWebGL2Context ? null : glMock;
      return null;
    }
    appendChild(child: MockElement) {
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    removeChild(child: MockElement) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    replaceChildren(...children: MockElement[]) {
      this.childNodes = children;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600 };
    }
    setAttribute() {}
    removeAttribute() {}
    getAttribute() {
      return null;
    }
    closest() {
      return null;
    }
    focus() {}
    blur() {}
    addEventListener(type: string, cb: (e: any) => void) {
      (listeners[type] ??= []).push(cb);
    }
    removeEventListener(type: string, cb: (e: any) => void) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((fn) => fn !== cb);
    }
    dispatchEvent(evt: { type: string; preventDefault?: () => void }) {
      for (const fn of listeners[evt.type] ?? []) {
        fn(evt);
      }
      return true;
    }
    remove() {}
  }

  (globalThis as any).OffscreenCanvas = MockElement;
  (globalThis as any).document = {
    createElement: () => new MockElement(),
    createTextNode: (text: string) => {
      const el = new MockElement();
      el.textContent = text;
      return el;
    },
    createDocumentFragment: () => new MockElement(),
    body: new MockElement(),
  };
  (globalThis as any).window = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).WebGL2RenderingContext = function WebGL2RenderingContext() {};

  const restore = () => {
    (globalThis as any).document = origDoc;
    (globalThis as any).window = origWin;
    (globalThis as any).OffscreenCanvas = origOffscreen;
    (globalThis as any).WebGL2RenderingContext = origWebGL2;
  };

  return { log, MockElement, restore };
}

describe('WebGL2 Core Primitives', () => {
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

describe('WebGL2 Renderer & Performance', () => {
  let restoreEnv: (() => void) | null = null;

  afterEach(() => {
    vi.useRealTimers();
    restoreEnv?.();
    restoreEnv = null;
  });

  it('GlyphAtlas tracks minimal dirty sub-rect and provides O(1) ASCII cache', () => {
    const env = createWebGL2TestEnv();
    restoreEnv = env.restore;

    const atlas = new GlyphAtlas(2048, 1);
    const initial = atlas.consumeDirtyRect();
    expect(initial).toEqual({ x: 0, y: 0, w: 2048, h: 2048 });
    expect(atlas.dirty).toBe(false);
    expect(atlas.consumeDirtyRect()).toBeNull();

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

  it('WebGL2Backend.syncAtlas uploads only the dirty sub-rectangle instead of full 16MB texture', async () => {
    const env = createWebGL2TestEnv();
    restoreEnv = env.restore;

    const backend = new WebGL2Backend();
    const canvas = (globalThis as any).document.createElement('canvas');
    await backend.init(canvas);

    const atlas = new GlyphAtlas(2048, 1);
    const firstBytes = backend.syncAtlas(atlas);
    expect(firstBytes).toBe(2048 * 2048 * 4);

    env.log.atlasUploads.length = 0;
    atlas.getGlyph('λ');
    const deltaBytes = backend.syncAtlas(atlas);
    expect(deltaBytes).toBeGreaterThan(0);
    expect(deltaBytes).toBeLessThan(4096);
    expect(env.log.atlasUploads).toHaveLength(1);
    expect(env.log.atlasUploads[0].w).toBeLessThan(64);
    expect(env.log.atlasUploads[0].h).toBeLessThan(64);

    expect(backend.syncAtlas(atlas)).toBe(0);
    backend.destroy();
  });

  it('WebGL2ViewRenderer reuses static glyph buffers across caret moves, cursor blinks, and overscan scrolls', async () => {
    vi.useFakeTimers();
    const env = createWebGL2TestEnv();
    restoreEnv = env.restore;

    let telemetry: WebGL2Telemetry | null = null;
    const renderer = new WebGL2ViewRenderer((t) => {
      telemetry = t;
    });
    await renderer.init();

    const lineText = 'const answer = compute(42, "hello");';
    const makeSnap = (overrides: Partial<WebGL2RenderSnapshot> = {}): WebGL2RenderSnapshot => ({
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

    renderer.render(makeSnap());
    expect(telemetry!.glyphInstances).toBeGreaterThan(500);

    // Move cursor to another line with same contentVersion
    env.log.atlasUploads.length = 0;
    env.log.bufferSubDataCalls.length = 0;
    renderer.render(
      makeSnap({
        activeViewLine: 5,
        activeModelLine: 5,
        cursorViewLine: 5,
        cursorPixelLeft: 48,
      })
    );
    expect(env.log.atlasUploads).toHaveLength(0);
    expect(telemetry!.uploadedBytes).toBeLessThan(2048);

    // Cursor blink timer tick must ONLY touch overlayRectBuffer (<= 3 rects = 60 bytes)
    env.log.bufferSubDataCalls.length = 0;
    vi.advanceTimersByTime(530);
    expect(telemetry!.uploadedBytes).toBeLessThanOrEqual(60);

    // Pure scroll inside overscan window writes only scrollY uniforms (3 uniform writes = 48 bytes), 0 vertex/atlas bytes
    renderer.render(makeSnap({ scrollOnly: true, startViewLine: 2, endViewLine: 26, scrollTop: 21 }));
    env.log.bufferSubDataCalls.length = 0;
    renderer.render(makeSnap({ scrollOnly: true, startViewLine: 3, endViewLine: 27, scrollTop: 42 }));
    expect(telemetry!.uploadedBytes).toBe(48);
    expect(env.log.bufferSubDataCalls).toHaveLength(0);
    // Verify Y-flipped WebGL2 scissor coordinates for 800x600 viewport (gutter = 68px, content = 732px)
    expect(env.log.scissors).toContainEqual({ x: 68, y: 0, w: 732, h: 600 });
    expect(env.log.scissors).toContainEqual({ x: 0, y: 0, w: 68, h: 600 });

    renderer.destroy();
  });

  it('WebGL2ViewRenderer horizontally culls huge lines and aligns tabSize stops', async () => {
    const env = createWebGL2TestEnv();
    restoreEnv = env.restore;

    let telemetry: WebGL2Telemetry | null = null;
    const renderer = new WebGL2ViewRenderer((t) => {
      telemetry = t;
    });
    await renderer.init();

    const hugeLine = 'abcdefghij'.repeat(1000);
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

    expect(telemetry!.glyphInstances).toBeLessThan(300);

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
    expect(contentBuf.f32[0]).toBe(66);
    expect(contentBuf.f32[10]).toBe(98);

    renderer.destroy();
  });

  it('EditorView falls back cleanly to DOM when WebGL2 context fails or webglcontextlost fires', async () => {
    const envFail = createWebGL2TestEnv({ failWebGL2Context: true });
    restoreEnv = envFail.restore;

    const mount1 = new envFail.MockElement() as unknown as HTMLElement;
    const buf1 = new PieceTreeTextBuffer('const a = 1;', '\n');
    const view1 = new EditorView(mount1, buf1, { renderer: 'webgl2' });
    await new Promise((r) => setTimeout(r, 0));
    expect(view1.getRendererMode()).toBe('dom');
    envFail.restore();
    restoreEnv = null;

    const envOk = createWebGL2TestEnv({ failWebGL2Context: false });
    restoreEnv = envOk.restore;
    const mount2 = new envOk.MockElement() as unknown as HTMLElement;
    const buf2 = new PieceTreeTextBuffer('const b = 2;', '\n');
    const view2 = new EditorView(mount2, buf2, { renderer: 'webgl2' });
    await new Promise((r) => setTimeout(r, 0));
    expect(view2.getRendererMode()).toBe('webgl2');

    // Simulate webglcontextlost on the WebGL2 canvas
    const canvas = (view2 as any).webgl2Renderer.canvas;
    let prevented = false;
    canvas.dispatchEvent({
      type: 'webglcontextlost',
      preventDefault: () => {
        prevented = true;
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(prevented).toBe(true);
    expect(view2.getRendererMode()).toBe('dom');
  });
});
