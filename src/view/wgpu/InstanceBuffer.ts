/**
 * Growable typed storage for per-instance WebGPU vertex attributes.
 * Each instance occupies `stride` 32-bit words; `f32` and `u32` alias the same ArrayBuffer.
 */
export class InstanceBuffer {
  buffer: ArrayBuffer;
  f32: Float32Array;
  u32: Uint32Array;
  count = 0;
  dirtyFrom = 0;

  constructor(readonly stride: number, initialCapacity = 1024) {
    this.buffer = new ArrayBuffer(initialCapacity * stride * 4);
    this.f32 = new Float32Array(this.buffer);
    this.u32 = new Uint32Array(this.buffer);
  }

  get capacity(): number {
    return this.f32.length / this.stride;
  }

  get byteLength(): number {
    return this.count * this.stride * 4;
  }

  reset(): void {
    this.count = 0;
    this.dirtyFrom = 0;
  }

  markClean(): void {
    this.dirtyFrom = this.count;
  }

  /** Reserve `n` instances and return the 32-bit word offset of the first one. */
  alloc(n: number): number {
    const need = this.count + n;
    if (need > this.capacity) {
      let nextCap = this.capacity;
      while (nextCap < need) nextCap *= 2;
      const next = new ArrayBuffer(nextCap * this.stride * 4);
      new Uint32Array(next).set(this.u32.subarray(0, this.count * this.stride));
      this.buffer = next;
      this.f32 = new Float32Array(next);
      this.u32 = new Uint32Array(next);
    }
    const offset = this.count * this.stride;
    if (this.count < this.dirtyFrom) {
      this.dirtyFrom = this.count;
    }
    this.count = need;
    return offset;
  }

  /** Push a rect instance (stride = 5 words: x, y, w, h, rgba). */
  pushRect(x: number, y: number, w: number, h: number, rgba: number): void {
    const o = this.alloc(1);
    this.f32[o] = x;
    this.f32[o + 1] = y;
    this.f32[o + 2] = w;
    this.f32[o + 3] = h;
    this.u32[o + 4] = rgba >>> 0;
  }

  /** Push a glyph instance (stride = 10 words: x, y, w, h, u0, v0, u1, v1, rgba, flags). */
  pushGlyph(
    x: number,
    y: number,
    w: number,
    h: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    rgba: number,
    colored: boolean
  ): void {
    const o = this.alloc(1);
    this.f32[o] = x;
    this.f32[o + 1] = y;
    this.f32[o + 2] = w;
    this.f32[o + 3] = h;
    this.f32[o + 4] = u0;
    this.f32[o + 5] = v0;
    this.f32[o + 6] = u1;
    this.f32[o + 7] = v1;
    this.u32[o + 8] = rgba >>> 0;
    this.u32[o + 9] = colored ? 1 : 0;
  }
}
