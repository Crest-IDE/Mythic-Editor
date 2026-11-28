/**
 * Mythic Editor - Prefix Sum Computer for Fast Line Projection Lookup
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/common/model/prefixSumComputer.ts
 *
 * Enables $O(\log N)$ lookup between visual viewLineNumber and modelLineNumber
 * when lines are wrapped into multiple visual slices.
 */

export interface IViewLineLocation {
  /**
   * 1-based logical line number in the text buffer.
   */
  readonly modelLineNumber: number;
  /**
   * 0-based slice index for wrapped lines (0 = first line, 1 = first continuation, etc.).
   */
  readonly outputLineIndex: number;
  /**
   * True if this visual line is the first slice of its model line (shows line number in gutter).
   */
  readonly isFirstViewLine: boolean;
}

export class PrefixSumComputer {
  private values: Uint32Array;
  private prefixSum: Uint32Array;
  private isValid: boolean = false;

  constructor(values: number[] = []) {
    this.values = new Uint32Array(values);
    this.prefixSum = new Uint32Array(values.length);
    this.recompute();
  }

  public getCount(): number {
    return this.values.length;
  }

  public getTotalSum(): number {
    if (this.values.length === 0) return 0;
    if (!this.isValid) this.recompute();
    return this.prefixSum[this.values.length - 1];
  }

  public setValue(index: number, value: number): void {
    if (index >= 0 && index < this.values.length) {
      if (this.values[index] !== value) {
        this.values[index] = value;
        this.isValid = false;
      }
    }
  }

  public setValues(values: number[]): void {
    this.values = new Uint32Array(values);
    this.prefixSum = new Uint32Array(values.length);
    this.recompute();
  }

  private recompute(): void {
    let sum = 0;
    for (let i = 0; i < this.values.length; i++) {
      sum += this.values[i];
      this.prefixSum[i] = sum;
    }
    this.isValid = true;
  }

  /**
   * Given a 1-based visual viewLineNumber, returns the 1-based modelLineNumber and 0-based outputLineIndex.
   */
  public getLocationAtViewLine(viewLineNumber: number): IViewLineLocation {
    if (this.values.length === 0) {
      return { modelLineNumber: 1, outputLineIndex: 0, isFirstViewLine: true };
    }
    if (!this.isValid) {
      this.recompute();
    }

    const clampedViewLine = Math.max(1, Math.min(viewLineNumber, this.getTotalSum()));
    const targetAccum = clampedViewLine;

    // Binary search over prefixSum array
    let low = 0;
    let high = this.prefixSum.length - 1;
    let foundIndex = 0;

    while (low <= high) {
      const mid = low + (((high - low) / 2) | 0);
      const sum = this.prefixSum[mid];

      if (sum >= targetAccum) {
        foundIndex = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }

    const modelLineNumber = foundIndex + 1;
    const prevSum = foundIndex > 0 ? this.prefixSum[foundIndex - 1] : 0;
    const outputLineIndex = clampedViewLine - prevSum - 1;

    return {
      modelLineNumber,
      outputLineIndex,
      isFirstViewLine: outputLineIndex === 0
    };
  }

  /**
   * Given a 1-based modelLineNumber and 0-based outputLineIndex, returns the 1-based visual viewLineNumber.
   */
  public getViewLineNumber(modelLineNumber: number, outputLineIndex: number = 0): number {
    if (this.values.length === 0) return 1;
    if (!this.isValid) this.recompute();

    const modelIndex = Math.max(0, Math.min(modelLineNumber - 1, this.values.length - 1));
    const prevSum = modelIndex > 0 ? this.prefixSum[modelIndex - 1] : 0;
    const viewLine = prevSum + outputLineIndex + 1;

    return viewLine;
  }
}
