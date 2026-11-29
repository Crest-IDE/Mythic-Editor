/**
 * Mythic Editor - View Gutter (Line Numbers)
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/browser/viewParts/lineNumbers/lineNumbers.js
 *
 * Virtualized line numbers gutter synchronized with the main line view.
 */

import { Viewport } from './Viewport';

export class ViewGutter {
  private static readonly MAX_POOL_SIZE = 128;

  readonly container: HTMLElement;
  private readonly viewport: Viewport;
  private renderedNumbers: Map<number, HTMLElement> = new Map();
  private domPool: HTMLElement[] = [];

  constructor(viewport: Viewport) {
    this.viewport = viewport;
    this.container = document.createElement('div');
    this.container.className = 'mythic-gutter';
    this.container.style.width = `${viewport.gutterWidth}px`;
  }

  update(startLineNumber: number, endLineNumber: number, activeLineNumber?: number, textProvider?: (line: number) => string): void {
    for (const [line, el] of this.renderedNumbers.entries()) {
      if (line < startLineNumber || line > endLineNumber) {
        if (el.parentNode === this.container) {
          this.container.removeChild(el);
        }
        this.renderedNumbers.delete(line);
        if (this.domPool.length < ViewGutter.MAX_POOL_SIZE) {
          this.domPool.push(el);
        }
      }
    }

    const heightPx = `${this.viewport.lineHeight}px`;

    for (let line = startLineNumber; line <= endLineNumber; line++) {
      let numEl = this.renderedNumbers.get(line);
      const nextText = textProvider ? textProvider(line) : line.toString();

      if (!numEl) {
        numEl = this.domPool.pop();
        if (!numEl) {
          numEl = document.createElement('div');
          numEl.className = 'mythic-line-number';
        }
        numEl.style.height = heightPx;
        numEl.style.lineHeight = heightPx;
        numEl.style.top = `${this.viewport.getLineTop(line)}px`;
        if (numEl.textContent !== nextText) {
          numEl.textContent = nextText;
        }

        this.container.appendChild(numEl);
        this.renderedNumbers.set(line, numEl);
      } else {
        if (textProvider && numEl.textContent !== nextText) {
          numEl.textContent = nextText;
        }
      }

      if (line === activeLineNumber) {
        numEl.classList.add('active');
      } else {
        numEl.classList.remove('active');
      }
    }
  }

  flush(): void {
    for (const el of this.renderedNumbers.values()) {
      if (el.parentNode === this.container) {
        this.container.removeChild(el);
      }
    }
    this.renderedNumbers.clear();
    this.domPool.length = 0;
  }
}
