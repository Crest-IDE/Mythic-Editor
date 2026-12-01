/**
 * Minimal WebGPU type declarations & color helpers for Mythic Editor's wgpu renderer.
 * Avoids external @webgpu/types dependency while preserving strict TypeScript safety.
 */

export interface WgpuNavigator extends Navigator {
  gpu?: {
    requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<WgpuAdapter | null>;
    getPreferredCanvasFormat(): string;
  };
}

export interface WgpuAdapter {
  requestDevice(): Promise<WgpuDevice>;
}

export interface WgpuDevice {
  limits: { maxTextureDimension2D: number };
  lost: Promise<{ reason: string; message: string }>;
  queue: WgpuQueue;
  createShaderModule(desc: { code: string }): WgpuShaderModule;
  createBuffer(desc: { size: number; usage: number; mappedAtCreation?: boolean }): WgpuBuffer;
  createTexture(desc: {
    size: [number, number, number?];
    format: string;
    usage: number;
  }): WgpuTexture;
  createSampler(desc: {
    magFilter?: string;
    minFilter?: string;
    addressModeU?: string;
    addressModeV?: string;
  }): WgpuSampler;
  createBindGroupLayout(desc: { entries: unknown[] }): WgpuBindGroupLayout;
  createPipelineLayout(desc: { bindGroupLayouts: WgpuBindGroupLayout[] }): WgpuPipelineLayout;
  createRenderPipeline(desc: unknown): WgpuRenderPipeline;
  createBindGroup(desc: { layout: WgpuBindGroupLayout; entries: unknown[] }): WgpuBindGroup;
  createCommandEncoder(): WgpuCommandEncoder;
  destroy(): void;
}

export interface WgpuQueue {
  writeBuffer(buffer: WgpuBuffer, bufferOffset: number, data: ArrayBuffer | ArrayBufferView, dataOffset?: number, size?: number): void;
  writeTexture(
    destination: { texture: WgpuTexture; origin?: [number, number, number?] },
    data: ArrayBufferView | HTMLCanvasElement | OffscreenCanvas,
    dataLayout: { offset?: number; bytesPerRow: number; rowsPerImage?: number },
    size: [number, number, number?]
  ): void;
  copyExternalImageToTexture?(
    source: { source: HTMLCanvasElement | OffscreenCanvas; origin?: [number, number] },
    destination: { texture: WgpuTexture; origin?: [number, number, number?] },
    copySize: [number, number, number?]
  ): void;
  submit(commandBuffers: WgpuCommandBuffer[]): void;
}

export interface WgpuBuffer {
  size: number;
  destroy(): void;
}

export interface WgpuTexture {
  createView(): WgpuTextureView;
  destroy(): void;
}

export interface WgpuTextureView {}
export interface WgpuSampler {}
export interface WgpuShaderModule {}
export interface WgpuBindGroupLayout {}
export interface WgpuPipelineLayout {}
export interface WgpuBindGroup {}
export interface WgpuCommandBuffer {}

export interface WgpuRenderPipeline {
  getBindGroupLayout(index: number): WgpuBindGroupLayout;
}

export interface WgpuCanvasContext {
  configure(desc: {
    device: WgpuDevice;
    format: string;
    alphaMode?: 'opaque' | 'premultiplied';
  }): void;
  getCurrentTexture(): WgpuTexture;
}

export interface WgpuCommandEncoder {
  beginRenderPass(desc: {
    colorAttachments: Array<{
      view: WgpuTextureView;
      clearValue?: { r: number; g: number; b: number; a: number };
      loadOp: 'clear' | 'load';
      storeOp: 'store' | 'discard';
    }>;
  }): WgpuRenderPassEncoder;
  finish(): WgpuCommandBuffer;
}

export interface WgpuRenderPassEncoder {
  setPipeline(pipeline: WgpuRenderPipeline): void;
  setBindGroup(index: number, bindGroup: WgpuBindGroup): void;
  setVertexBuffer(slot: number, buffer: WgpuBuffer, offset?: number, size?: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}

export const GPU_BUFFER_USAGE = {
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  COPY_DST: 0x0008,
} as const;

export const GPU_TEXTURE_USAGE = {
  COPY_DST: 0x0002,
  TEXTURE_BINDING: 0x0004,
  RENDER_ATTACHMENT: 0x0010,
} as const;

export const GPU_SHADER_STAGE = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
} as const;

/** Pack CSS hex/rgb(a) color into 0xAABBGGRR little-endian uint32 for WGSL unpack4x8unorm. */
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
