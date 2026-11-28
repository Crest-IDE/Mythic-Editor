/**
 * Mythic Editor - Model Line Projection & Coordinate Translation
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/common/viewModel/modelLineProjection.ts
 *
 * Projects a single logical text model line into one or multiple visual view lines
 * when word wrap is enabled, providing bidirectional coordinate translation.
 */

import { ILineBreakData } from './LineBreaksComputer';
import { Position } from './Position';

export class ModelLineProjection {
  public readonly breakData: ILineBreakData | null;

  constructor(breakData: ILineBreakData | null = null) {
    this.breakData = breakData;
  }

  /**
   * Number of visual view lines this model line projects into.
   */
  public getViewLineCount(): number {
    return this.breakData ? this.breakData.breakOffsets.length : 1;
  }

  /**
   * Get 0-based [startOffset, endOffset] within the model line for a specific view slice.
   */
  public getOffsets(outputLineIndex: number): { startOffset: number; endOffset: number } {
    if (!this.breakData) {
      return { startOffset: 0, endOffset: -1 };
    }
    const startOffset = outputLineIndex > 0 ? this.breakData.breakOffsets[outputLineIndex - 1] : 0;
    const endOffset = this.breakData.breakOffsets[outputLineIndex];
    return { startOffset, endOffset };
  }

  /**
   * Get the rendered string for a view line slice, including wrapped indentation.
   */
  public getViewLineContent(modelLineText: string, outputLineIndex: number): string {
    if (!this.breakData) {
      return modelLineText;
    }

    const { startOffset, endOffset } = this.getOffsets(outputLineIndex);
    const slice = modelLineText.slice(startOffset, endOffset);

    if (outputLineIndex > 0 && this.breakData.wrappedTextIndentLength > 0) {
      return ' '.repeat(this.breakData.wrappedTextIndentLength) + slice;
    }
    return slice;
  }

  /**
   * Translates visual view column (1-based) on a specific slice to logical model column (1-based).
   */
  public getModelColumnOfViewColumn(outputLineIndex: number, viewColumn: number): number {
    if (!this.breakData) {
      return viewColumn;
    }

    let outputOffset = Math.max(0, viewColumn - 1);
    if (outputLineIndex > 0 && this.breakData.wrappedTextIndentLength > 0) {
      outputOffset = Math.max(0, outputOffset - this.breakData.wrappedTextIndentLength);
    }

    const startOffset = outputLineIndex > 0 ? this.breakData.breakOffsets[outputLineIndex - 1] : 0;
    const endOffset = this.breakData.breakOffsets[outputLineIndex];
    const clampedOffset = Math.min(startOffset + outputOffset, endOffset);

    return clampedOffset + 1;
  }

  /**
   * Translates logical model column (1-based) to visual slice index (0-based) and view column (1-based).
   */
  public getViewPositionOfModelColumn(
    modelColumn: number,
    affinity: 'left' | 'right' = 'right'
  ): { outputLineIndex: number; viewColumn: number } {
    if (!this.breakData) {
      return { outputLineIndex: 0, viewColumn: modelColumn };
    }

    const breakOffsets = this.breakData.breakOffsets;
    const inputOffset = Math.max(0, modelColumn - 1);

    let low = 0;
    let high = breakOffsets.length - 1;
    let mid = 0;

    while (low <= high) {
      mid = low + (((high - low) / 2) | 0);
      const midStop = breakOffsets[mid];
      const midStart = mid > 0 ? breakOffsets[mid - 1] : 0;

      if (affinity === 'left') {
        if (inputOffset <= midStart) {
          high = mid - 1;
        } else if (inputOffset > midStop) {
          low = mid + 1;
        } else {
          break;
        }
      } else {
        if (inputOffset < midStart) {
          high = mid - 1;
        } else if (inputOffset >= midStop) {
          low = mid + 1;
        } else {
          break;
        }
      }
    }

    const outputLineIndex = Math.min(Math.max(0, mid), breakOffsets.length - 1);
    const startOffset = outputLineIndex > 0 ? breakOffsets[outputLineIndex - 1] : 0;
    let outputOffset = inputOffset - startOffset;

    if (outputLineIndex > 0 && this.breakData.wrappedTextIndentLength > 0) {
      outputOffset += this.breakData.wrappedTextIndentLength;
    }

    return {
      outputLineIndex,
      viewColumn: outputOffset + 1
    };
  }
}
