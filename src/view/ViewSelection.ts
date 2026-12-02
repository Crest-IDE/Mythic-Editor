/**
 * Mythic Editor - View Selection Overlay
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/browser/viewParts/selections/selections.js
 *
 * Renders selection highlight rectangles spanning across lines for the active selection.
 */

import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { Selection } from '../core/model/Selection';
import { Viewport } from './Viewport';

export interface IViewLineInfoProvider {
  getLineLength?(lineNumber: number): number;
  getLineContent(lineNumber: number): string;
}

export class ViewSelection {
  readonly container: HTMLElement;
  private readonly viewport: Viewport;
  private selectionElements: HTMLElement[] = [];

  constructor(viewport: Viewport) {
    this.viewport = viewport;
    this.container = document.createElement('div');
    this.container.className = 'mythic-selection-layer';
  }

  update(
    selection: Selection,
    buffer: ITextBuffer | IViewLineInfoProvider,
    offsetProvider?: (lineNumber: number, column: number) => number | null,
    visibleStartLine?: number,
    visibleEndLine?: number
  ): void {
    if (selection.isEmpty()) {
      this.clear();
      return;
    }

    const startLine = selection.startLineNumber;
    const endLine = selection.endLineNumber;
    const fromLine = visibleStartLine !== undefined ? Math.max(startLine, visibleStartLine) : startLine;
    const toLine = visibleEndLine !== undefined ? Math.min(endLine, visibleEndLine) : endLine;

    if (fromLine > toLine) {
      this.clear();
      return;
    }

    let usedCount = 0;

    for (let line = fromLine; line <= toLine; line++) {
      const lineContent = buffer.getLineContent(line);
      const lineLen = typeof (buffer as any).getLineLength === 'function'
        ? (buffer as any).getLineLength(line)
        : lineContent.length;
      let left = 0;
      let width = 0;
      const getOffset = (col: number) => {
        const measured = offsetProvider?.(line, col);
        if (measured !== null && measured !== undefined && (measured > 0 || col === 1)) {
          return measured;
        }
        return this.viewport.getColumnLeft(col, lineContent);
      };

      if (startLine === endLine) {
        // Single line selection
        left = getOffset(selection.startColumn);
        const right = getOffset(selection.endColumn);
        width = Math.max(0, right - left);
      } else if (line === startLine) {
        // First line of multi-line selection
        left = getOffset(selection.startColumn);
        const right = getOffset(lineLen + 1);
        width = Math.max(0, right - left + this.viewport.charWidth * 0.5);
      } else if (line === endLine) {
        // Last line of multi-line selection
        left = 0;
        width = Math.max(0, getOffset(selection.endColumn));
      } else {
        // Middle line of multi-line selection
        left = 0;
        width = Math.max(0, getOffset(lineLen + 1) + this.viewport.charWidth * 0.5);
      }

      if (width > 0) {
        let rectEl = this.selectionElements[usedCount];
        if (!rectEl) {
          rectEl = document.createElement('div');
          rectEl.className = 'mythic-selection-rect';
          this.container.appendChild(rectEl);
          this.selectionElements.push(rectEl);
        }
        rectEl.style.height = `${this.viewport.lineHeight}px`;
        rectEl.style.transform = `translate3d(${left}px, ${this.viewport.getLineTop(line)}px, 0)`;
        rectEl.style.width = `${width}px`;
        usedCount++;
      }
    }

    while (this.selectionElements.length > usedCount) {
      const el = this.selectionElements.pop()!;
      if (el.parentNode === this.container) {
        this.container.removeChild(el);
      }
    }
  }

  clear(): void {
    while (this.selectionElements.length > 0) {
      const el = this.selectionElements.pop()!;
      if (el.parentNode === this.container) {
        this.container.removeChild(el);
      }
    }
  }
}
