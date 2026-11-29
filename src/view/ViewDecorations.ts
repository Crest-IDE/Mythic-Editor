import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { Viewport } from './Viewport';

export type DecorationKind = 'line' | 'squiggle' | 'underline';

export interface IDecorationItem {
  line?: number;
  startLineNumber?: number;
  startColumn?: number;
  endColumn?: number;
  kind?: DecorationKind;
  wholeLine?: boolean;
  color?: string;
  afterText?: string;
  afterColumn?: number;
}

/**
 * Mythic Editor - View Decorators Layer
 *
 * Renders owner-scoped line highlights, range squiggles/underlines, and inline
 * after-line annotations in sync with [Viewport] metrics and visible lines.
 */
export class ViewDecorations {
  readonly element: HTMLElement;
  private collections: Map<string, IDecorationItem[]> = new Map();

  constructor(private readonly viewport: Viewport) {
    this.element = document.createElement('div');
    this.element.className = 'mythic-decorations-layer';
  }

  setDecorations(owner: string, key: string, items: IDecorationItem[]): void {
    const compositeKey = `${owner}:${key}`;
    if (!items || items.length === 0) {
      this.collections.delete(compositeKey);
    } else {
      this.collections.set(compositeKey, items);
    }
  }

  clearDecorations(owner: string, key: string): void {
    this.collections.delete(`${owner}:${key}`);
  }

  disposeOwner(owner: string): void {
    const prefix = `${owner}:`;
    for (const k of Array.from(this.collections.keys())) {
      if (k.startsWith(prefix)) {
        this.collections.delete(k);
      }
    }
  }

  render(visibleStartModelLine: number, visibleEndModelLine: number, buffer: ITextBuffer): void {
    this.element.innerHTML = '';
    if (this.collections.size === 0) return;

    const lineHeight = this.viewport.lineHeight;
    const fragment = document.createDocumentFragment();
    const lineCount = buffer.getLineCount();

    for (const items of this.collections.values()) {
      for (const item of items) {
        const line = Math.max(1, Math.min(lineCount, Number(item.line ?? item.startLineNumber ?? 1)));
        if (line < visibleStartModelLine || line > visibleEndModelLine) continue;

        const top = this.viewport.getLineTop(line);
        const lineContent = buffer.getLineContent(line);

        if (item.kind === 'line' || item.wholeLine) {
          const el = document.createElement('div');
          el.className = 'mythic-deco-line';
          el.style.top = `${top}px`;
          el.style.height = `${lineHeight}px`;
          if (item.color) el.style.backgroundColor = item.color;
          fragment.appendChild(el);
        }

        if (item.kind === 'squiggle' || item.kind === 'underline') {
          const startCol = Math.max(1, Number(item.startColumn ?? 1));
          const endCol = Math.max(startCol + 1, Number(item.endColumn ?? startCol + 1));
          const left = this.viewport.getColumnLeft(startCol, lineContent);
          const right = this.viewport.getColumnLeft(endCol, lineContent);
          const el = document.createElement('div');
          el.className = 'mythic-deco-squiggle';
          el.style.top = `${top}px`;
          el.style.height = `${lineHeight}px`;
          el.style.left = `${left}px`;
          el.style.width = `${Math.max(4, right - left)}px`;
          if (item.color) el.style.borderBottomColor = item.color;
          fragment.appendChild(el);
        }

        if (item.afterText) {
          const badge = document.createElement('span');
          badge.className = 'mythic-deco-after';
          badge.style.top = `${top}px`;
          badge.style.height = `${lineHeight}px`;
          badge.style.lineHeight = `${lineHeight}px`;
          if (item.afterColumn) {
            badge.style.left = `${this.viewport.getColumnLeft(Number(item.afterColumn), lineContent)}px`;
          } else {
            const endX = this.viewport.getColumnLeft(lineContent.length + 1, lineContent);
            badge.style.left = `${endX + 12}px`;
          }
          if (item.color) badge.style.color = item.color;
          badge.textContent = String(item.afterText);
          fragment.appendChild(badge);
        }
      }
    }

    this.element.appendChild(fragment);
  }
}
