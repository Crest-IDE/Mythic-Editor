/**
 * WebGPU (wgpu) Render Backend for Mythic Editor.
 * Executes instanced Rect and Glyph draw passes with scissor clipping
 * and incremental vertex buffer / atlas texture uploads.
 */

import { GlyphAtlas } from './GlyphAtlas';
import { InstanceBuffer } from './InstanceBuffer';
import { GLYPH_SHADER_WGSL, RECT_SHADER_WGSL } from './shaders';
import {
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  GPU_TEXTURE_USAGE,
  WgpuBindGroup,
  WgpuBindGroupLayout,
  WgpuBuffer,
  WgpuCanvasContext,
  WgpuDevice,
  WgpuNavigator,
  WgpuRenderPipeline,
  WgpuSampler,
  WgpuTexture,
  unpackColorToClear,
} from './wgpuTypes';

export interface ScissorClip {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WgpuDrawPass {
  kind: 'rect' | 'glyph';
  buffer: InstanceBuffer;
  first: number;
  count: number;
  offsetX: number;
  offsetY: number;
  clip?: ScissorClip | null;
}

export interface WgpuFrameStats {
  drawCalls: number;
  uploadedBytes: number;
}

interface GpuBufferEntry {
  gpuBuffer: WgpuBuffer;
  capacityBytes: number;
}

export class WebGPUBackend {
  private device!: WgpuDevice;
  private context!: WgpuCanvasContext;
  private format = 'bgra8unorm';

  private rectPipeline!: WgpuRenderPipeline;
  private glyphPipeline!: WgpuRenderPipeline;
  private rectBindGroupLayout!: WgpuBindGroupLayout;
  private glyphBindGroupLayout!: WgpuBindGroupLayout;

  private uniformPool: Array<{
    buffer: WgpuBuffer;
    rectBindGroup: WgpuBindGroup;
    glyphBindGroup: WgpuBindGroup | null;
    lastW: number;
    lastH: number;
    lastOffX: number;
    lastOffY: number;
  }> = [];
  private uniformData = new Float32Array(4); // viewportW, viewportH, scrollX, scrollY

  private atlasTexture!: WgpuTexture;
  private atlasSampler!: WgpuSampler;
  private atlasSize = 0;

  private gpuBuffers = new WeakMap<InstanceBuffer, GpuBufferEntry>();
  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private _lost = false;
  private _initialized = false;

  onLost: ((reason: string) => void) | null = null;

  static isSupported(): boolean {
    const nav = typeof navigator !== 'undefined' ? (navigator as WgpuNavigator) : undefined;
    return Boolean(nav?.gpu);
  }

  get lost(): boolean {
    return this._lost;
  }

  get initialized(): boolean {
    return this._initialized;
  }

  async init(canvas: HTMLCanvasElement): Promise<void> {
    const nav = navigator as WgpuNavigator;
    if (!nav.gpu) {
      throw new Error('WebGPU (navigator.gpu) is not supported in this browser.');
    }

    const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('No WebGPU adapter found (GPU/driver may not support WebGPU).');
    }

    this.device = await adapter.requestDevice();
    this.format = nav.gpu.getPreferredCanvasFormat();

    const ctx = canvas.getContext('webgpu') as unknown as WgpuCanvasContext | null;
    if (!ctx) {
      throw new Error('Failed to acquire WebGPU canvas context.');
    }
    this.context = ctx;
    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'premultiplied',
    });

    this.device.lost.then((info) => {
      this._lost = true;
      this.onLost?.(info.message || info.reason || 'WebGPU device lost');
    });

    this.createPipelines();
    this._initialized = true;
  }

  private createPipelines(): void {
    const uniformLayoutEntry = {
      binding: 0,
      visibility: GPU_SHADER_STAGE.VERTEX,
      buffer: { type: 'uniform' },
    };

    this.rectBindGroupLayout = this.device.createBindGroupLayout({
      entries: [uniformLayoutEntry],
    });

    this.glyphBindGroupLayout = this.device.createBindGroupLayout({
      entries: [
        uniformLayoutEntry,
        {
          binding: 1,
          visibility: GPU_SHADER_STAGE.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: 2,
          visibility: GPU_SHADER_STAGE.FRAGMENT,
          sampler: { type: 'filtering' },
        },
      ],
    });

    const alphaBlend = {
      color: {
        srcFactor: 'src-alpha',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      },
      alpha: {
        srcFactor: 'one',
        dstFactor: 'one-minus-src-alpha',
        operation: 'add',
      },
    };

    const rectShader = this.device.createShaderModule({ code: RECT_SHADER_WGSL });
    this.rectPipeline = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.rectBindGroupLayout] }),
      vertex: {
        module: rectShader,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 5 * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'uint32' },
            ],
          },
        ],
      },
      fragment: {
        module: rectShader,
        entryPoint: 'fs_main',
        targets: [{ format: this.format, blend: alphaBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const glyphShader = this.device.createShaderModule({ code: GLYPH_SHADER_WGSL });
    this.glyphPipeline = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.glyphBindGroupLayout] }),
      vertex: {
        module: glyphShader,
        entryPoint: 'vs_main',
        buffers: [
          {
            arrayStride: 10 * 4,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'uint32' },
              { shaderLocation: 3, offset: 36, format: 'uint32' },
            ],
          },
        ],
      },
      fragment: {
        module: glyphShader,
        entryPoint: 'fs_main',
        targets: [{ format: this.format, blend: alphaBlend }],
      },
      primitive: { topology: 'triangle-list' },
    });

    this.atlasSampler = this.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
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

  private getUniformSlot(index: number): {
    buffer: WgpuBuffer;
    rectBindGroup: WgpuBindGroup;
    glyphBindGroup: WgpuBindGroup | null;
    lastW: number;
    lastH: number;
    lastOffX: number;
    lastOffY: number;
  } {
    while (this.uniformPool.length <= index) {
      const buffer = this.device.createBuffer({
        size: 16,
        usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
      });
      const rectBindGroup = this.device.createBindGroup({
        layout: this.rectBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer } }],
      });
      const glyphBindGroup = this.atlasTexture
        ? this.device.createBindGroup({
            layout: this.glyphBindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer } },
              { binding: 1, resource: this.atlasTexture.createView() },
              { binding: 2, resource: this.atlasSampler },
            ],
          })
        : null;
      this.uniformPool.push({
        buffer,
        rectBindGroup,
        glyphBindGroup,
        lastW: -1,
        lastH: -1,
        lastOffX: Number.NaN,
        lastOffY: Number.NaN,
      });
    }
    return this.uniformPool[index];
  }

  syncAtlas(atlas: GlyphAtlas): number {
    if (!this._initialized || this._lost) return 0;

    if (this.atlasSize !== atlas.size) {
      this.atlasTexture?.destroy();
      this.atlasSize = atlas.size;
      this.atlasTexture = this.device.createTexture({
        size: [atlas.size, atlas.size, 1],
        format: 'rgba8unorm',
        usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
      });
      const texView = this.atlasTexture.createView();
      for (const slot of this.uniformPool) {
        slot.glyphBindGroup = this.device.createBindGroup({
          layout: this.glyphBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: slot.buffer } },
            { binding: 1, resource: texView },
            { binding: 2, resource: this.atlasSampler },
          ],
        });
      }
      atlas.dirty = true;
    }

    const dirtyRect = atlas.consumeDirtyRect();
    if (!dirtyRect) return 0;

    if (typeof this.device.queue.copyExternalImageToTexture === 'function') {
      this.device.queue.copyExternalImageToTexture(
        { source: atlas.canvas, origin: [dirtyRect.x, dirtyRect.y] },
        { texture: this.atlasTexture, origin: [dirtyRect.x, dirtyRect.y, 0] },
        [dirtyRect.w, dirtyRect.h, 1]
      );
    }
    return dirtyRect.w * dirtyRect.h * 4;
  }

  private uploadInstanceBuffer(inst: InstanceBuffer): { gpuBuffer: WgpuBuffer; uploadedBytes: number } {
    let entry = this.gpuBuffers.get(inst);
    const neededBytes = Math.max(64, inst.byteLength);

    if (!entry || entry.capacityBytes < neededBytes) {
      entry?.gpuBuffer.destroy();
      const capBytes = Math.max(neededBytes, inst.capacity * inst.stride * 4);
      const gpuBuffer = this.device.createBuffer({
        size: capBytes,
        usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      entry = { gpuBuffer, capacityBytes: capBytes };
      this.gpuBuffers.set(inst, entry);
      inst.dirtyFrom = 0;
    }

    let uploadedBytes = 0;
    if (inst.dirtyFrom < inst.count) {
      const startWord = inst.dirtyFrom * inst.stride;
      const wordCount = (inst.count - inst.dirtyFrom) * inst.stride;
      const byteOffset = startWord * 4;
      this.device.queue.writeBuffer(
        entry.gpuBuffer,
        byteOffset,
        inst.u32,
        startWord,
        wordCount
      );
      uploadedBytes = wordCount * 4;
      inst.markClean();
    }

    return { gpuBuffer: entry.gpuBuffer, uploadedBytes };
  }

  render(clearRgba: number, passes: WgpuDrawPass[]): WgpuFrameStats {
    if (!this._initialized || this._lost) {
      return { drawCalls: 0, uploadedBytes: 0 };
    }

    let uploadedBytes = 0;
    let drawCalls = 0;

    const currentTexture = this.context.getCurrentTexture();
    const encoder = this.device.createCommandEncoder();
    const passEncoder = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: currentTexture.createView(),
          clearValue: unpackColorToClear(clearRgba),
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });

    const devW = Math.max(1, Math.round(this.cssWidth * this.dpr));
    const devH = Math.max(1, Math.round(this.cssHeight * this.dpr));

    for (let i = 0; i < passes.length; i++) {
      const p = passes[i];
      if (p.count <= 0) continue;

      const { gpuBuffer, uploadedBytes: up } = this.uploadInstanceBuffer(p.buffer);
      uploadedBytes += up;

      const slot = this.getUniformSlot(i);
      if (
        slot.lastW !== this.cssWidth ||
        slot.lastH !== this.cssHeight ||
        slot.lastOffX !== p.offsetX ||
        slot.lastOffY !== p.offsetY
      ) {
        this.uniformData[0] = this.cssWidth;
        this.uniformData[1] = this.cssHeight;
        this.uniformData[2] = p.offsetX;
        this.uniformData[3] = p.offsetY;
        this.device.queue.writeBuffer(slot.buffer, 0, this.uniformData);
        slot.lastW = this.cssWidth;
        slot.lastH = this.cssHeight;
        slot.lastOffX = p.offsetX;
        slot.lastOffY = p.offsetY;
        uploadedBytes += 16;
      }

      if (p.clip) {
        const sx = Math.max(0, Math.floor(p.clip.x * this.dpr));
        const sy = Math.max(0, Math.floor(p.clip.y * this.dpr));
        const sw = Math.max(0, Math.min(devW - sx, Math.ceil(p.clip.w * this.dpr)));
        const sh = Math.max(0, Math.min(devH - sy, Math.ceil(p.clip.h * this.dpr)));
        if (sw <= 0 || sh <= 0) continue;
        passEncoder.setScissorRect(sx, sy, sw, sh);
      } else {
        passEncoder.setScissorRect(0, 0, devW, devH);
      }

      if (p.kind === 'rect') {
        passEncoder.setPipeline(this.rectPipeline);
        passEncoder.setBindGroup(0, slot.rectBindGroup);
      } else {
        if (!slot.glyphBindGroup) continue;
        passEncoder.setPipeline(this.glyphPipeline);
        passEncoder.setBindGroup(0, slot.glyphBindGroup);
      }

      passEncoder.setVertexBuffer(0, gpuBuffer);
      passEncoder.draw(6, p.count, 0, p.first);
      drawCalls++;
    }

    passEncoder.end();
    this.device.queue.submit([encoder.finish()]);

    return { drawCalls, uploadedBytes };
  }

  destroy(): void {
    for (const slot of this.uniformPool) {
      slot.buffer.destroy();
    }
    this.uniformPool = [];
    this.atlasTexture?.destroy();
    this.device?.destroy();
    this._initialized = false;
  }
}
