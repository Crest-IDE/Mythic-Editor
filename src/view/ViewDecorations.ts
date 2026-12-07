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

export interface IViewDecorationMapper {
  isLineHidden(modelLineNumber: number): boolean;
  getViewLinesForModelLine(modelLineNumber: number): { startViewLine: number; endViewLine: number };
  convertModelPositionToViewPosition(
    modelLineNumber: number,
    column: number,
    affinity?: 'left' | 'right'
  ): { viewLineNumber: number; viewColumn: number };
  getViewLineContent(viewLineNumber: number): string;
}

/**
 * Mythic Editor - View Decorators Layer
 *
 * Renders owner-scoped line highlights, range highlights, squiggles/underlines,
 * and inline after-line annotations in sync with [Viewport] metrics and
 * wrapped/folded view lines.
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

  render(
    visibleStartModelLine: number,
    visibleEndModelLine: number,
    buffer: ITextBuffer,
    mapper?: IViewDecorationMapper
  ): void {
    this.element.innerHTML = '';
    if (this.collections.size === 0) return;

    const lineHeight = this.viewport.lineHeight;
    const fragment = document.createDocumentFragment();
    const lineCount = buffer.getLineCount();

    for (const items of this.collections.values()) {
      for (const item of items) {
        const line = Math.max(1, Math.min(lineCount, Number(item.line ?? item.startLineNumber ?? 1)));
        if (line < visibleStartModelLine || line > visibleEndModelLine) continue;
        if (mapper?.isLineHidden(line)) continue;

        const viewSpan = mapper
          ? mapper.getViewLinesForModelLine(line)
          : { startViewLine: line, endViewLine: line };

        const isRangeLineBg =
          item.kind === 'line' &&
          item.wholeLine === false &&
          item.startColumn !== undefined &&
          item.endColumn !== undefined;

        if ((item.kind === 'line' && !isRangeLineBg) || item.wholeLine) {
          for (let vl = viewSpan.startViewLine; vl <= viewSpan.endViewLine; vl++) {
            const el = document.createElement('div');
            el.className = 'mythic-deco-line';
            el.style.top = `${this.viewport.getLineTop(vl)}px`;
            el.style.height = `${lineHeight}px`;
            if (item.color) el.style.backgroundColor = item.color;
            fragment.appendChild(el);
          }
        }

        if (isRangeLineBg || item.kind === 'squiggle' || item.kind === 'underline') {
          const startCol = Math.max(1, Number(item.startColumn ?? 1));
          const endCol = Math.max(startCol + 1, Number(item.endColumn ?? startCol + 1));

          const startView = mapper
            ? mapper.convertModelPositionToViewPosition(line, startCol, 'right')
            : { viewLineNumber: line, viewColumn: startCol };
          const endView = mapper
            ? mapper.convertModelPositionToViewPosition(line, endCol, 'left')
            : { viewLineNumber: line, viewColumn: endCol };

          for (let vl = startView.viewLineNumber; vl <= endView.viewLineNumber; vl++) {
            const viewContent = mapper ? mapper.getViewLineContent(vl) : buffer.getLineContent(vl);
            const segStartCol = vl === startView.viewLineNumber ? startView.viewColumn : 1;
            const segEndCol =
              vl === endView.viewLineNumber ? endView.viewColumn : viewContent.length + 1;
            if (vl > startView.viewLineNumber && vl === endView.viewLineNumber && segEndCol <= segStartCol) {
              continue;
            }
            const left = this.viewport.getColumnLeft(segStartCol, viewContent);
            const right = this.viewport.getColumnLeft(Math.max(segStartCol + 1, segEndCol), viewContent);

            const el = document.createElement('div');
            el.className = isRangeLineBg ? 'mythic-deco-inline-range' : 'mythic-deco-squiggle';
            el.style.top = `${this.viewport.getLineTop(vl)}px`;
            el.style.height = `${lineHeight}px`;
            el.style.left = `${left}px`;
            el.style.width = `${Math.max(4, right - left)}px`;
            if (item.color) {
              if (isRangeLineBg) {
                el.style.backgroundColor = item.color;
              } else {
                el.style.borderBottomColor = item.color;
              }
            }
            fragment.appendChild(el);
          }
        }

        if (item.afterText) {
          const targetViewLine = viewSpan.endViewLine;
          const viewContent = mapper
            ? mapper.getViewLineContent(targetViewLine)
            : buffer.getLineContent(line);
          const badge = document.createElement('span');
          badge.className = 'mythic-deco-after';
          badge.style.top = `${this.viewport.getLineTop(targetViewLine)}px`;
          badge.style.height = `${lineHeight}px`;
          badge.style.lineHeight = `${lineHeight}px`;
          if (item.afterColumn) {
            const afterView = mapper
              ? mapper.convertModelPositionToViewPosition(line, Number(item.afterColumn))
              : { viewLineNumber: targetViewLine, viewColumn: Number(item.afterColumn) };
            const afterContent = mapper
              ? mapper.getViewLineContent(afterView.viewLineNumber)
              : viewContent;
            badge.style.top = `${this.viewport.getLineTop(afterView.viewLineNumber)}px`;
            badge.style.left = `${this.viewport.getColumnLeft(afterView.viewColumn, afterContent)}px`;
          } else {
            const endX = this.viewport.getColumnLeft(viewContent.length + 1, viewContent);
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
