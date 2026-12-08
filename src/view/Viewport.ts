/**
 * Mythic Editor - Viewport & Virtualization Coordinate Model
 *
 * Manages scroll offsets and calculates visible line intervals based on
 * fixed line height geometry, mirroring Monaco's ViewLayout calculations.
 */

import { CursorColumns } from '../core/model/CursorColumns';

export interface IVisibleLinesRange {
  readonly startLineNumber: number;
  readonly endLineNumber: number;
}

export class Viewport {
  scrollTop: number = 0;
  scrollLeft: number = 0;
  topPadding: number = 0;
  viewportWidth: number = 800;
  viewportHeight: number = 600;
  lineHeight: number = 21;
  charWidth: number = 8.4;
  spaceWidth: number = 8.4;
  tabSize: number = 4;
  gutterWidth: number = 68;
  overscanLines: number = 15;

  // Monaco layout constants (vs/editor/common/config/editorOptions.ts line 2956-2959)
  // lineDecorationsWidth = 10 (base) + 16 (folding control slot) = 26px
  readonly lineDecorationsWidth: number = 26;
  readonly lineNumbersMinChars: number = 5; // lineNumbersMinChars default: 5

  constructor(lineHeight: number = 21, charWidth: number = 8.4, spaceWidth: number = charWidth, tabSize: number = 4) {
    this.lineHeight = lineHeight;
    this.charWidth = charWidth;
    this.spaceWidth = spaceWidth;
    this.tabSize = tabSize;
    this.gutterWidth = this.computeGutterWidth(1);
  }

  /**
   * Monaco-equivalent calculation for line numbers margin and contentLeft offset.
   * Reference: vs/editor/common/config/editorOptions.ts (computeLayoutInfo)
   */
  computeGutterWidth(totalLineCount: number, showLineNumbers: boolean = true): number {
    if (!showLineNumbers) {
      return this.lineDecorationsWidth;
    }
    const digitCount = Math.max(
      this.lineNumbersMinChars,
      Math.floor(Math.log10(Math.max(1, totalLineCount))) + 1
    );
    const lineNumbersWidth = Math.round(digitCount * this.charWidth);
    return lineNumbersWidth + this.lineDecorationsWidth;
  }

  get height(): number {
    return this.viewportHeight;
  }
  set height(val: number) {
    this.viewportHeight = Math.max(0, val);
  }

  get width(): number {
    return this.viewportWidth;
  }
  set width(val: number) {
    this.viewportWidth = Math.max(0, val);
  }

  /**
   * Set viewport pixel dimensions.
   */
  setDimensions(width: number, height: number): void {
    this.viewportWidth = Math.max(0, width);
    this.viewportHeight = Math.max(0, height);
  }

  /**
   * Calculate currently visible line numbers including overscan buffer.
   */
  getVisibleLines(totalLineCount: number): IVisibleLinesRange {
    if (totalLineCount <= 0) {
      return { startLineNumber: 1, endLineNumber: 1 };
    }

    const effectiveTop = Math.max(0, this.scrollTop - this.topPadding);
    const effectiveBottom = Math.max(0, this.scrollTop + this.viewportHeight - this.topPadding);
    const firstVisible = Math.floor(effectiveTop / this.lineHeight) + 1;
    const lastVisible = Math.ceil(effectiveBottom / this.lineHeight);

    const rawStart = Math.max(1, firstVisible - this.overscanLines);
    const rawEnd = Math.min(totalLineCount, lastVisible + this.overscanLines);

    const startLineNumber = Math.min(totalLineCount, rawStart);
    const endLineNumber = Math.max(startLineNumber, Math.min(totalLineCount, rawEnd));

    return {
      startLineNumber,
      endLineNumber
    };
  }

  /**
   * Pixel Y offset for the top of a line (0-based relative to total document).
   */
  getLineTop(lineNumber: number): number {
    return (Math.max(1, lineNumber) - 1) * this.lineHeight;
  }

  /**
   * Total virtual height of document including scroll beyond last line (matching Monaco).
   */
  getTotalHeight(totalLineCount: number, scrollBeyondLastLine: boolean = true): number {
    const contentHeight = Math.max(1, totalLineCount) * this.lineHeight;
    if (!scrollBeyondLastLine) {
      return contentHeight;
    }
    const scrollBeyond = Math.max(0, this.viewportHeight - this.lineHeight);
    return contentHeight + scrollBeyond;
  }

  /**
   * Pixel X offset for a column (1-based column).
   * When lineContent is provided, calculates the true visible column using
   * CursorColumns (Monaco standard), accounting for tabs, full-width CJK,
   * and multi-code-point emojis.
   */
  getColumnLeft(column: number, lineContent?: string): number {
    if (lineContent !== undefined) {
      const visibleCol = CursorColumns.visibleColumnFromColumn(lineContent, column, this.tabSize);
      return visibleCol * this.charWidth;
    }
    return (Math.max(1, column) - 1) * this.charWidth;
  }

  /**
   * Convert document Y coordinate to 1-based lineNumber.
   */
  getLineNumberAtY(y: number, totalLineCount: number): number {
    const rawLine = Math.floor(y / this.lineHeight) + 1;
    return Math.max(1, Math.min(rawLine, totalLineCount));
  }

  /**
   * Convert line X coordinate (excluding gutter) to 1-based column.
   * When lineContent is provided, converts from visual grid column to model column.
   */
  getColumnAtX(x: number, lineLength: number, lineContent?: string): number {
    if (lineContent !== undefined) {
      const targetVisibleCol = Math.max(0, Math.round(x / this.charWidth));
      return CursorColumns.columnFromVisibleColumn(lineContent, targetVisibleCol, this.tabSize);
    }
    const rawCol = Math.round(x / this.charWidth) + 1;
    return Math.max(1, Math.min(rawCol, lineLength + 1));
  }
}
