/**
 * Mythic Editor - View Gutter (Line Numbers)
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/browser/viewParts/lineNumbers/lineNumbers.js
 *
 * Virtualized line numbers gutter synchronized with the main line view.
 */

import { Viewport } from './Viewport';

export type FoldIndicatorState = 'expanded' | 'collapsed' | 'none';

export class ViewGutter {
  private static readonly MAX_POOL_SIZE = 128;

  readonly container: HTMLElement;
  private readonly viewport: Viewport;
  private renderedNumbers: Map<number, HTMLElement> = new Map();
  private domPool: HTMLElement[] = [];
  private renderedFoldControls: Map<number, HTMLElement> = new Map();
  private foldPool: HTMLElement[] = [];
  private foldControlToLine: Map<HTMLElement, number> = new Map();
  private onToggleFoldHandler?: (viewLine: number) => void;

  constructor(viewport: Viewport) {
    this.viewport = viewport;
    this.container = document.createElement('div');
    this.container.className = 'mythic-gutter';
    this.container.style.width = `${viewport.gutterWidth}px`;

    this.container.addEventListener?.('click', (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const control = target?.closest?.('.mythic-fold-control') as HTMLElement | null;
      if (!control) return;
      const viewLine = this.foldControlToLine.get(control);
      if (viewLine !== undefined && this.onToggleFoldHandler) {
        e.stopPropagation?.();
        this.onToggleFoldHandler(viewLine);
      }
    });
  }

  getFoldControlElement(viewLineNumber: number): HTMLElement | undefined {
    return this.renderedFoldControls.get(viewLineNumber);
  }

  getLineNumberElement(viewLineNumber: number): HTMLElement | undefined {
    return this.renderedNumbers.get(viewLineNumber);
  }

  update(
    startLineNumber: number,
    endLineNumber: number,
    activeLineNumber?: number | { startLineNumber: number; endLineNumber: number },
    textProvider?: (line: number) => string,
    foldStateProvider?: (line: number) => FoldIndicatorState,
    onToggleFold?: (line: number) => void,
    showLineNumbers: boolean = true,
    isRelative: boolean = false
  ): void {
    this.onToggleFoldHandler = onToggleFold;
    const activeStart =
      typeof activeLineNumber === 'number' ? activeLineNumber : activeLineNumber?.startLineNumber;
    const activeEnd =
      typeof activeLineNumber === 'number' ? activeLineNumber : activeLineNumber?.endLineNumber;

    for (const [line, el] of this.renderedNumbers.entries()) {
      if (!showLineNumbers || line < startLineNumber || line > endLineNumber) {
        if (el.parentNode === this.container) {
          this.container.removeChild(el);
        }
        this.renderedNumbers.delete(line);
        if (this.domPool.length < ViewGutter.MAX_POOL_SIZE) {
          this.domPool.push(el);
        }
      }
    }

    for (const [line, el] of this.renderedFoldControls.entries()) {
      if (line < startLineNumber || line > endLineNumber || !foldStateProvider) {
        if (el.parentNode === this.container) {
          this.container.removeChild(el);
        }
        this.renderedFoldControls.delete(line);
        this.foldControlToLine.delete(el);
        if (this.foldPool.length < ViewGutter.MAX_POOL_SIZE) {
          this.foldPool.push(el);
        }
      }
    }

    const heightPx = `${this.viewport.lineHeight}px`;

    for (let line = startLineNumber; line <= endLineNumber; line++) {
      if (showLineNumbers) {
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
          if (numEl.style.height !== heightPx) {
            numEl.style.height = heightPx;
          }
          if (numEl.style.lineHeight !== heightPx) {
            numEl.style.lineHeight = heightPx;
          }
          const topPx = `${this.viewport.getLineTop(line)}px`;
          if (numEl.style.top !== topPx) {
            numEl.style.top = topPx;
          }
          if (textProvider && numEl.textContent !== nextText) {
            numEl.textContent = nextText;
          }
        }

        const isLineActive =
          activeStart !== undefined &&
          activeEnd !== undefined &&
          line >= activeStart &&
          line <= activeEnd;

        if (isLineActive) {
          numEl.classList.add('active');
          if (isRelative && nextText !== '') {
            numEl.classList.add('relative-current-line-number');
          } else {
            numEl.classList.remove('relative-current-line-number');
          }
        } else {
          numEl.classList.remove('active');
          numEl.classList.remove('relative-current-line-number');
        }
      }

      if (foldStateProvider) {
        const foldState = foldStateProvider(line);
        let foldEl = this.renderedFoldControls.get(line);
        if (foldState === 'none') {
          if (foldEl) {
            if (foldEl.parentNode === this.container) {
              this.container.removeChild(foldEl);
            }
            this.renderedFoldControls.delete(line);
            this.foldControlToLine.delete(foldEl);
            if (this.foldPool.length < ViewGutter.MAX_POOL_SIZE) {
              this.foldPool.push(foldEl);
            }
          }
        } else {
          if (!foldEl) {
            foldEl = this.foldPool.pop();
            if (!foldEl) {
              foldEl = document.createElement('div');
            }
            foldEl.style.height = heightPx;
            foldEl.style.lineHeight = heightPx;
            foldEl.style.top = `${this.viewport.getLineTop(line)}px`;
            this.container.appendChild(foldEl);
            this.renderedFoldControls.set(line, foldEl);
          }
          this.foldControlToLine.set(foldEl, line);
          const nextClass = `mythic-fold-control ${foldState}`;
          if (foldEl.className !== nextClass) {
            foldEl.className = nextClass;
          }
          const glyph = foldState === 'collapsed' ? '›' : '⌄';
          if (foldEl.textContent !== glyph) {
            foldEl.textContent = glyph;
          }
          foldEl.setAttribute?.('aria-label', foldState === 'collapsed' ? 'Expand fold' : 'Collapse fold');
        }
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

    for (const el of this.renderedFoldControls.values()) {
      if (el.parentNode === this.container) {
        this.container.removeChild(el);
      }
    }
    this.renderedFoldControls.clear();
    this.foldControlToLine.clear();
    this.foldPool.length = 0;
  }
}
