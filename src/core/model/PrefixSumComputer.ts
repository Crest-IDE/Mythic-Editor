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
  private readonly prefixSumValidIndex: Int32Array;

  constructor(values: Uint32Array | number[] = []) {
    this.values = values instanceof Uint32Array ? values : new Uint32Array(values);
    this.prefixSum = new Uint32Array(this.values.length);
    this.prefixSumValidIndex = new Int32Array(1);
    this.prefixSumValidIndex[0] = -1;
  }

  public getCount(): number {
    return this.values.length;
  }

  public getTotalSum(): number {
    if (this.values.length === 0) return 0;
    return this._getPrefixSum(this.values.length - 1);
  }

  public getPrefixSum(index: number): number {
    if (index < 0 || this.values.length === 0) {
      return 0;
    }
    return this._getPrefixSum(index >>> 0);
  }

  private _getPrefixSum(index: number): number {
    if (index <= this.prefixSumValidIndex[0]) {
      return this.prefixSum[index];
    }

    let startIndex = this.prefixSumValidIndex[0] + 1;
    if (startIndex === 0) {
      this.prefixSum[0] = this.values[0];
      startIndex++;
    }

    if (index >= this.values.length) {
      index = this.values.length - 1;
    }

    for (let i = startIndex; i <= index; i++) {
      this.prefixSum[i] = this.prefixSum[i - 1] + this.values[i];
    }
    this.prefixSumValidIndex[0] = Math.max(this.prefixSumValidIndex[0], index);
    return this.prefixSum[index];
  }

  public setValue(index: number, value: number): boolean {
    if (index < 0 || index >= this.values.length) {
      return false;
    }
    const uintVal = value >>> 0;
    if (this.values[index] === uintVal) {
      return false;
    }
    this.values[index] = uintVal;
    if (index - 1 < this.prefixSumValidIndex[0]) {
      this.prefixSumValidIndex[0] = index - 1;
    }
    return true;
  }

  public insertValues(insertIndex: number, insertValues: Uint32Array | number[]): boolean {
    insertIndex = insertIndex >>> 0;
    const insertArr = insertValues instanceof Uint32Array ? insertValues : new Uint32Array(insertValues);
    const insertValuesLen = insertArr.length;
    if (insertValuesLen === 0) {
      return false;
    }

    const oldValues = this.values;
    const oldPrefixSum = this.prefixSum;
    const clampedIndex = Math.min(insertIndex, oldValues.length);

    this.values = new Uint32Array(oldValues.length + insertValuesLen);
    this.values.set(oldValues.subarray(0, clampedIndex), 0);
    this.values.set(oldValues.subarray(clampedIndex), clampedIndex + insertValuesLen);
    this.values.set(insertArr, clampedIndex);

    if (clampedIndex - 1 < this.prefixSumValidIndex[0]) {
      this.prefixSumValidIndex[0] = clampedIndex - 1;
    }

    this.prefixSum = new Uint32Array(this.values.length);
    if (this.prefixSumValidIndex[0] >= 0) {
      this.prefixSum.set(oldPrefixSum.subarray(0, this.prefixSumValidIndex[0] + 1));
    }
    return true;
  }

  public removeValues(startIndex: number, count: number): boolean {
    startIndex = startIndex >>> 0;
    count = count >>> 0;

    const oldValues = this.values;
    const oldPrefixSum = this.prefixSum;

    if (startIndex >= oldValues.length) {
      return false;
    }

    const maxCount = oldValues.length - startIndex;
    if (count >= maxCount) {
      count = maxCount;
    }
    if (count === 0) {
      return false;
    }

    this.values = new Uint32Array(oldValues.length - count);
    this.values.set(oldValues.subarray(0, startIndex), 0);
    this.values.set(oldValues.subarray(startIndex + count), startIndex);

    this.prefixSum = new Uint32Array(this.values.length);
    if (startIndex - 1 < this.prefixSumValidIndex[0]) {
      this.prefixSumValidIndex[0] = startIndex - 1;
    }
    if (this.prefixSumValidIndex[0] >= 0) {
      this.prefixSum.set(oldPrefixSum.subarray(0, this.prefixSumValidIndex[0] + 1));
    }
    return true;
  }

  public setValues(values: Uint32Array | number[]): void {
    this.values = values instanceof Uint32Array ? values : new Uint32Array(values);
    this.prefixSum = new Uint32Array(this.values.length);
    this.prefixSumValidIndex[0] = -1;
  }

  /**
   * Given a 1-based visual viewLineNumber, returns the 1-based modelLineNumber and 0-based outputLineIndex.
   */
  public getLocationAtViewLine(viewLineNumber: number): IViewLineLocation {
    if (this.values.length === 0) {
      return { modelLineNumber: 1, outputLineIndex: 0, isFirstViewLine: true };
    }

    const totalSum = this.getTotalSum();
    const clampedViewLine = Math.max(1, Math.min(viewLineNumber, totalSum));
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

    const modelIndex = Math.max(0, Math.min(modelLineNumber - 1, this.values.length - 1));
    const prevSum = modelIndex > 0 ? this._getPrefixSum(modelIndex - 1) : 0;
    const viewLine = prevSum + outputLineIndex + 1;

    return viewLine;
  }
}
