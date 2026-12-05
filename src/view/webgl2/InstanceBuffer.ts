/**
 * Growable typed storage for per-instance WebGL2 vertex attributes.
 * Each instance occupies `stride` 32-bit words; `f32` and `u32` alias the same ArrayBuffer.
 */
export class InstanceBuffer {
  buffer: ArrayBuffer;
  f32: Float32Array;
  u32: Uint32Array;
  count = 0;
  dirtyFrom = 0;
  private _capacity: number;

  constructor(readonly stride: number, initialCapacity = 1024) {
    this._capacity = Math.max(1, initialCapacity);
    this.buffer = new ArrayBuffer(this._capacity * stride * 4);
    this.f32 = new Float32Array(this.buffer);
    this.u32 = new Uint32Array(this.buffer);
  }

  get capacity(): number {
    return this._capacity;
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

  /** Mark instances starting at `instanceIndex` as needing GPU re-upload. */
  markDirtyFrom(instanceIndex: number): void {
    if (instanceIndex < this.dirtyFrom) {
      this.dirtyFrom = Math.max(0, instanceIndex);
    }
  }

  private grow(need: number): void {
    let nextCap = this._capacity;
    while (nextCap < need) nextCap *= 2;
    const next = new ArrayBuffer(nextCap * this.stride * 4);
    new Uint32Array(next).set(this.u32.subarray(0, this.count * this.stride));
    this.buffer = next;
    this.f32 = new Float32Array(next);
    this.u32 = new Uint32Array(next);
    this._capacity = nextCap;
  }

  /** Reserve `n` instances and return the 32-bit word offset of the first one. */
  alloc(n: number): number {
    const need = this.count + n;
    if (need > this._capacity) {
      this.grow(need);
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
    const idx = this.count;
    if (idx >= this._capacity) {
      this.grow(idx + 1);
    }
    const o = idx * 5;
    if (idx < this.dirtyFrom) this.dirtyFrom = idx;
    this.count = idx + 1;
    const f32 = this.f32;
    f32[o] = x;
    f32[o + 1] = y;
    f32[o + 2] = w;
    f32[o + 3] = h;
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
    const idx = this.count;
    if (idx >= this._capacity) {
      this.grow(idx + 1);
    }
    const o = idx * 10;
    if (idx < this.dirtyFrom) this.dirtyFrom = idx;
    this.count = idx + 1;
    const f32 = this.f32;
    const u32 = this.u32;
    f32[o] = x;
    f32[o + 1] = y;
    f32[o + 2] = w;
    f32[o + 3] = h;
    f32[o + 4] = u0;
    f32[o + 5] = v0;
    f32[o + 6] = u1;
    f32[o + 7] = v1;
    u32[o + 8] = rgba >>> 0;
    u32[o + 9] = colored ? 1 : 0;
  }
}
