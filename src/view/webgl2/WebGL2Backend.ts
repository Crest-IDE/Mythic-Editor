/**
 * WebGL2 Render Backend for Mythic Editor.
 * Executes instanced Rect and Glyph draw passes with Y-flipped scissor clipping
 * and incremental vertex buffer / atlas texture uploads.
 */

import { GlyphAtlas } from './GlyphAtlas';
import { InstanceBuffer } from './InstanceBuffer';
import {
  GLYPH_FRAGMENT_SHADER,
  GLYPH_VERTEX_SHADER,
  RECT_FRAGMENT_SHADER,
  RECT_VERTEX_SHADER,
} from './shaders';
import {
  type WebGL2DrawPass,
  type WebGL2FrameStats,
  unpackColorToClear,
} from './webgl2Types';

interface GlBufferEntry {
  glBuffer: WebGLBuffer;
  capacityBytes: number;
  kind: 'rect' | 'glyph';
  vaos: Map<number, WebGLVertexArrayObject>;
}

interface ProgramUniformCache {
  lastW: number;
  lastH: number;
  lastOffX: number;
  lastOffY: number;
}

const QUAD_VERTICES = new Float32Array([
  0, 0,
  1, 0,
  0, 1,
  0, 1,
  1, 0,
  1, 1,
]);

export class WebGL2Backend {
  private gl!: WebGL2RenderingContext;
  private canvas: HTMLCanvasElement | null = null;
  private contextLostHandler: ((e: Event) => void) | null = null;

  private quadVbo: WebGLBuffer | null = null;
  private rectProgram: WebGLProgram | null = null;
  private glyphProgram: WebGLProgram | null = null;
  private rectFrameLoc: WebGLUniformLocation | null = null;
  private glyphFrameLoc: WebGLUniformLocation | null = null;
  private glyphAtlasLoc: WebGLUniformLocation | null = null;

  private rectUniformCache: ProgramUniformCache = {
    lastW: -1,
    lastH: -1,
    lastOffX: Number.NaN,
    lastOffY: Number.NaN,
  };
  private glyphUniformCache: ProgramUniformCache = {
    lastW: -1,
    lastH: -1,
    lastOffX: Number.NaN,
    lastOffY: Number.NaN,
  };

  private atlasTexture: WebGLTexture | null = null;
  private atlasSize = 0;

  private glBuffers = new WeakMap<InstanceBuffer, GlBufferEntry>();
  private trackedEntries = new Set<GlBufferEntry>();
  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private _lost = false;
  private _initialized = false;

  onLost: ((reason: string) => void) | null = null;

  static isSupported(): boolean {
    return typeof document !== 'undefined' && typeof WebGL2RenderingContext !== 'undefined';
  }

  get lost(): boolean {
    return this._lost;
  }

  get initialized(): boolean {
    return this._initialized;
  }

  async init(canvas: HTMLCanvasElement): Promise<void> {
    if (typeof WebGL2RenderingContext === 'undefined') {
      throw new Error('WebGL2RenderingContext is not supported in this environment.');
    }

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;

    if (!gl) {
      throw new Error('Failed to acquire WebGL2 context (GPU/driver may not support WebGL2).');
    }

    this.gl = gl;
    this.canvas = canvas;
    this._lost = false;

    if (typeof canvas.addEventListener === 'function') {
      this.contextLostHandler = (e: Event) => {
        if (typeof e.preventDefault === 'function') {
          e.preventDefault();
        }
        this._lost = true;
        this.onLost?.('WebGL2 context lost');
      };
      canvas.addEventListener('webglcontextlost', this.contextLostHandler);
    }

    this.createPipelines();
    this._initialized = true;
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error('Failed to allocate WebGL2 shader.');
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
      gl.deleteShader(shader);
      throw new Error(`WebGL2 shader compile failed: ${log}`);
    }
    return shader;
  }

  private createProgram(vsSource: string, fsSource: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vsSource);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSource);
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error('Failed to allocate WebGL2 program.');
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || 'Unknown program link error';
      gl.deleteProgram(program);
      throw new Error(`WebGL2 program link failed: ${log}`);
    }
    return program;
  }

  private createPipelines(): void {
    const gl = this.gl;

    this.quadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);

    this.rectProgram = this.createProgram(RECT_VERTEX_SHADER, RECT_FRAGMENT_SHADER);
    this.rectFrameLoc = gl.getUniformLocation(this.rectProgram, 'u_frame');

    this.glyphProgram = this.createProgram(GLYPH_VERTEX_SHADER, GLYPH_FRAGMENT_SHADER);
    this.glyphFrameLoc = gl.getUniformLocation(this.glyphProgram, 'u_frame');
    this.glyphAtlasLoc = gl.getUniformLocation(this.glyphProgram, 'u_atlas');

    gl.useProgram(this.glyphProgram);
    if (this.glyphAtlasLoc !== null) {
      gl.uniform1i(this.glyphAtlasLoc, 0);
    }
    gl.useProgram(null);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
  }

  resize(canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number, dpr: number): boolean {
    const w = Math.max(1, cssWidth);
    const h = Math.max(1, cssHeight);
    const devW = Math.max(1, Math.round(w * dpr));
    const devH = Math.max(1, Math.round(h * dpr));

    const changed = canvas.width !== devW || canvas.height !== devH || this.dpr !== dpr;
    this.cssWidth = w;
    this.cssHeight = h;
    this.dpr = dpr;

    if (changed) {
      canvas.width = devW;
      canvas.height = devH;
    }
    return changed;
  }

  syncAtlas(atlas: GlyphAtlas): number {
    if (!this._initialized || this._lost) return 0;
    const gl = this.gl;

    if (this.atlasSize !== atlas.size || !this.atlasTexture) {
      if (this.atlasTexture) {
        gl.deleteTexture(this.atlasTexture);
      }
      this.atlasSize = atlas.size;
      this.atlasTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, atlas.size, atlas.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      atlas.dirty = true;
    }

    const dirtyRect = atlas.consumeDirtyRect();
    if (!dirtyRect) return 0;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);

    if (
      dirtyRect.x === 0 &&
      dirtyRect.y === 0 &&
      dirtyRect.w === atlas.size &&
      dirtyRect.h === atlas.size
    ) {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        atlas.canvas as TexImageSource
      );
    } else {
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, dirtyRect.x);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, dirtyRect.y);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, atlas.size);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        dirtyRect.x,
        dirtyRect.y,
        dirtyRect.w,
        dirtyRect.h,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        atlas.canvas as TexImageSource
      );
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    }

    return dirtyRect.w * dirtyRect.h * 4;
  }

  private buildVao(glBuffer: WebGLBuffer, kind: 'rect' | 'glyph', first: number, strideWords: number): WebGLVertexArrayObject {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    if (!vao) {
      throw new Error('Failed to create WebGL2 VertexArrayObject.');
    }

    gl.bindVertexArray(vao);

    // Per-vertex unit quad at location 0
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    // Per-instance attributes
    const strideBytes = strideWords * 4;
    const baseOffset = first * strideBytes;
    gl.bindBuffer(gl.ARRAY_BUFFER, glBuffer);

    if (kind === 'rect') {
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, strideBytes, baseOffset);
      gl.vertexAttribDivisor(1, 1);

      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, strideBytes, baseOffset + 16);
      gl.vertexAttribDivisor(2, 1);
    } else {
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, strideBytes, baseOffset);
      gl.vertexAttribDivisor(1, 1);

      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, strideBytes, baseOffset + 16);
      gl.vertexAttribDivisor(2, 1);

      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, strideBytes, baseOffset + 32);
      gl.vertexAttribDivisor(3, 1);

      gl.enableVertexAttribArray(4);
      gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, strideBytes, baseOffset + 36);
      gl.vertexAttribDivisor(4, 1);
    }

    gl.bindVertexArray(null);
    return vao;
  }

  private uploadInstanceBuffer(
    inst: InstanceBuffer,
    kind: 'rect' | 'glyph',
    first: number
  ): { vao: WebGLVertexArrayObject; uploadedBytes: number } {
    const gl = this.gl;
    let entry = this.glBuffers.get(inst);
    const neededBytes = Math.max(64, inst.byteLength);

    if (!entry || entry.capacityBytes < neededBytes || entry.kind !== kind) {
      if (entry) {
        for (const vao of entry.vaos.values()) {
          gl.deleteVertexArray(vao);
        }
        gl.deleteBuffer(entry.glBuffer);
        this.trackedEntries.delete(entry);
      }
      const capBytes = Math.max(neededBytes, inst.capacity * inst.stride * 4);
      const glBuffer = gl.createBuffer();
      if (!glBuffer) {
        throw new Error('Failed to create WebGL2 instance buffer.');
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, glBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, capBytes, gl.DYNAMIC_DRAW);

      entry = {
        glBuffer,
        capacityBytes: capBytes,
        kind,
        vaos: new Map(),
      };
      this.glBuffers.set(inst, entry);
      this.trackedEntries.add(entry);
      inst.dirtyFrom = 0;
    }

    let uploadedBytes = 0;
    if (inst.dirtyFrom < inst.count) {
      const startWord = inst.dirtyFrom * inst.stride;
      const wordCount = (inst.count - inst.dirtyFrom) * inst.stride;
      const byteOffset = startWord * 4;
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.glBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, byteOffset, inst.u32, startWord, wordCount);
      uploadedBytes = wordCount * 4;
      inst.markClean();
    }

    let vao = entry.vaos.get(first);
    if (!vao) {
      vao = this.buildVao(entry.glBuffer, kind, first, inst.stride);
      entry.vaos.set(first, vao);
    }

    return { vao, uploadedBytes };
  }

  private updateUniformIfChanged(
    loc: WebGLUniformLocation | null,
    cache: ProgramUniformCache,
    offsetX: number,
    offsetY: number
  ): number {
    if (
      loc !== null &&
      (cache.lastW !== this.cssWidth ||
        cache.lastH !== this.cssHeight ||
        cache.lastOffX !== offsetX ||
        cache.lastOffY !== offsetY)
    ) {
      this.gl.uniform4f(loc, this.cssWidth, this.cssHeight, offsetX, offsetY);
      cache.lastW = this.cssWidth;
      cache.lastH = this.cssHeight;
      cache.lastOffX = offsetX;
      cache.lastOffY = offsetY;
      return 16;
    }
    return 0;
  }

  render(clearRgba: number, passes: WebGL2DrawPass[]): WebGL2FrameStats {
    if (!this._initialized || this._lost) {
      return { drawCalls: 0, uploadedBytes: 0 };
    }

    const gl = this.gl;
    const devW = Math.max(1, Math.round(this.cssWidth * this.dpr));
    const devH = Math.max(1, Math.round(this.cssHeight * this.dpr));

    gl.viewport(0, 0, devW, devH);
    gl.scissor(0, 0, devW, devH);
    const clear = unpackColorToClear(clearRgba);
    gl.clearColor(clear.r, clear.g, clear.b, clear.a);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let uploadedBytes = 0;
    let drawCalls = 0;
    let activeKind: 'rect' | 'glyph' | null = null;

    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p.count <= 0) continue;

      const { vao, uploadedBytes: up } = this.uploadInstanceBuffer(p.buffer, p.kind, p.first);
      uploadedBytes += up;

      if (p.clip) {
        const sx = Math.max(0, Math.floor(p.clip.x * this.dpr));
        const topDev = Math.max(0, Math.floor(p.clip.y * this.dpr));
        const sw = Math.max(0, Math.min(devW - sx, Math.ceil(p.clip.w * this.dpr)));
        const sh = Math.max(0, Math.min(devH - topDev, Math.ceil(p.clip.h * this.dpr)));
        if (sw <= 0 || sh <= 0) continue;
        // WebGL scissor origin is bottom-left; flip Y from top-down CSS coordinates
        const sy = Math.max(0, devH - (topDev + sh));
        gl.scissor(sx, sy, sw, sh);
      } else {
        gl.scissor(0, 0, devW, devH);
      }

      if (p.kind === 'rect') {
        if (activeKind !== 'rect') {
          gl.useProgram(this.rectProgram);
          activeKind = 'rect';
        }
        uploadedBytes += this.updateUniformIfChanged(this.rectFrameLoc, this.rectUniformCache, p.offsetX, p.offsetY);
      } else {
        if (!this.atlasTexture) continue;
        if (activeKind !== 'glyph') {
          gl.useProgram(this.glyphProgram);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, this.atlasTexture);
          activeKind = 'glyph';
        }
        uploadedBytes += this.updateUniformIfChanged(this.glyphFrameLoc, this.glyphUniformCache, p.offsetX, p.offsetY);
      }

      gl.bindVertexArray(vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, p.count);
      drawCalls++;
    }

    gl.bindVertexArray(null);
    return { drawCalls, uploadedBytes };
  }

  destroy(): void {
    const gl = this.gl;
    if (this.canvas && this.contextLostHandler && typeof this.canvas.removeEventListener === 'function') {
      this.canvas.removeEventListener('webglcontextlost', this.contextLostHandler);
      this.contextLostHandler = null;
    }

    if (gl) {
      for (const entry of this.trackedEntries) {
        for (const vao of entry.vaos.values()) {
          gl.deleteVertexArray(vao);
        }
        gl.deleteBuffer(entry.glBuffer);
      }
      this.trackedEntries.clear();

      if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
      if (this.atlasTexture) gl.deleteTexture(this.atlasTexture);
      if (this.rectProgram) gl.deleteProgram(this.rectProgram);
      if (this.glyphProgram) gl.deleteProgram(this.glyphProgram);
    }

    this.quadVbo = null;
    this.atlasTexture = null;
    this.rectProgram = null;
    this.glyphProgram = null;
    this.atlasSize = 0;
    this._initialized = false;
  }
}
