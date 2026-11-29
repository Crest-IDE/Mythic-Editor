/**
 * Mythic Editor - Virtualized Rendered Lines Collection with Tokenization Support
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/browser/view/viewLayer.js (RenderedLinesCollection)
 *
 * Efficiently manages line DOM nodes inside the viewport, recycling existing
 * nodes across scroll frames and rendering syntax-highlighted tokens (Tree-sitter/LSP).
 */

import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { Viewport } from './Viewport';
import { RangeUtil } from './RangeUtil';
import { IInvalidBracket } from '../core/language/BracketMatching';

export interface ILineToken {
  startIndex: number;
  endIndex: number;
  type: string;
}

export interface ILineTokensProvider {
  getLineTokens(lineNumber: number): ILineToken[] | undefined;
  prepareViewport?(startLineNumber: number, endLineNumber: number): void;
  getLineTokensIfCached?(lineNumber: number): ILineToken[] | undefined;
  onAsyncUpdate?(callback: () => void): () => void;
}

export interface IViewLineDataProvider {
  getLineContent(lineNumber: number): string;
  getLineLength?(lineNumber: number): number;
  getLineTokens?(lineNumber: number): ILineToken[] | undefined;
  getInvalidBrackets?(lineNumber: number): IInvalidBracket[] | undefined;
  isLineCollapsed?(lineNumber: number): boolean;
}

interface IRenderedLineMeta {
  text: string;
  tokens: ILineToken[] | undefined;
  invalidBrackets: IInvalidBracket[] | undefined;
  isCollapsed: boolean;
}

function shallowTokensEqual(a: ILineToken[] | undefined, b: ILineToken[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return a === undefined && b === undefined || (a?.length === 0 && b?.length === 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].startIndex !== b[i].startIndex || a[i].endIndex !== b[i].endIndex || a[i].type !== b[i].type) {
      return false;
    }
  }
  return true;
}

function shallowBracketsEqual(a: IInvalidBracket[] | undefined, b: IInvalidBracket[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return (!a || a.length === 0) && (!b || b.length === 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ar = a[i].range;
    const br = b[i].range;
    if (ar.startColumn !== br.startColumn || ar.endColumn !== br.endColumn || a[i].type !== b[i].type) {
      return false;
    }
  }
  return true;
}

export class RenderedLinesCollection {
  private static readonly MAX_POOL_SIZE = 128;
  private static readonly MAX_SPAN_POOL_SIZE = 512;
  private static readonly tokenClassCache: Map<string, string> = new Map();

  private readonly container: HTMLElement;
  private readonly viewport: Viewport;
  private renderedMap: Map<number, HTMLElement> = new Map();
  private renderedMeta: Map<number, IRenderedLineMeta> = new Map();
  private domPool: HTMLElement[] = [];
  private spanPool: HTMLElement[] = [];
  private tokensProvider: ILineTokensProvider | null = null;
  private invalidBracketsMap: Map<number, IInvalidBracket[]> = new Map();

  constructor(
    container: HTMLElement,
    viewport: Viewport,
    tokensProvider: ILineTokensProvider | null = null
  ) {
    this.container = container;
    this.viewport = viewport;
    this.tokensProvider = tokensProvider;
  }

  private static getTokenClassName(tokenType: string): string {
    let cached = RenderedLinesCollection.tokenClassCache.get(tokenType);
    if (cached !== undefined) {
      return cached;
    }
    const sanitizedType = tokenType.replace(/[^a-zA-Z0-9_-]/g, '-');
    const dashIdx = sanitizedType.indexOf('-');
    const baseType = dashIdx !== -1 ? sanitizedType.slice(0, dashIdx) : sanitizedType;
    cached = baseType !== sanitizedType
      ? `mtk-${sanitizedType} mythic-token-${sanitizedType} mtk-${baseType} mythic-token-${baseType}`
      : `mtk-${sanitizedType} mythic-token-${sanitizedType}`;
    RenderedLinesCollection.tokenClassCache.set(tokenType, cached);
    return cached;
  }

  /**
   * Set or update invalid bracket decorations.
   */
  setInvalidBrackets(invalidBrackets: IInvalidBracket[]): void {
    this.invalidBracketsMap.clear();
    for (const b of invalidBrackets) {
      const line = b.range.startLineNumber;
      let list = this.invalidBracketsMap.get(line);
      if (!list) {
        list = [];
        this.invalidBracketsMap.set(line, list);
      }
      list.push(b);
    }
    this.renderedMeta.clear();
  }

  getInvalidBrackets(lineNumber: number): IInvalidBracket[] | undefined {
    return this.invalidBracketsMap.get(lineNumber);
  }

  /**
   * Attach or update the syntax tokens provider (e.g. Tree-sitter highlighter).
   */
  setTokensProvider(provider: ILineTokensProvider | null): void {
    this.tokensProvider = provider;
    this.renderedMeta.clear();
  }

  getTokensProvider(): ILineTokensProvider | null {
    return this.tokensProvider;
  }

  /**
   * Get the rendered DOM line element for a 1-based line number if currently in viewport.
   */
  getLineElement(lineNumber: number): HTMLElement | undefined {
    return this.renderedMap.get(lineNumber);
  }

  /**
   * Reads precise horizontal sub-pixel offset for a 1-based column from the rendered DOM element.
   * Returns null if line is not currently rendered or running in headless environment.
   */
  getHorizontalOffset(lineNumber: number, column: number): number | null {
    const lineEl = this.renderedMap.get(lineNumber);
    if (!lineEl) {
      return null;
    }
    return RangeUtil.readHorizontalOffset(lineEl, column - 1);
  }

  /**
   * Maps a DOM node and character offset back to a 1-based column.
   */
  getColumnFromNodeOffset(lineNumber: number, targetNode: Node, nodeOffset: number): number | null {
    const lineEl = this.renderedMap.get(lineNumber);
    if (!lineEl) {
      return null;
    }
    return RangeUtil.getColumnFromNodeOffset(lineEl, targetNode, nodeOffset);
  }

  /**
   * Synchronize rendered DOM lines with the current visible range.
   */
  update(
    startLineNumber: number,
    endLineNumber: number,
    buffer: ITextBuffer | IViewLineDataProvider,
    tokensProvider?: ILineTokensProvider
  ): void {
    const provider = tokensProvider ?? this.tokensProvider;

    // 1. Recycle nodes that scrolled outside the visible window into domPool (+ spans into spanPool)
    for (const [line, el] of this.renderedMap.entries()) {
      if (line < startLineNumber || line > endLineNumber) {
        if (el.parentNode === this.container) {
          this.container.removeChild(el);
        }
        this.clearLineChildren(el);
        this.renderedMap.delete(line);
        this.renderedMeta.delete(line);
        if (this.domPool.length < RenderedLinesCollection.MAX_POOL_SIZE) {
          this.domPool.push(el);
        }
      }
    }

    // 2. Render lines entering the visible window, reusing pooled DOM elements
    const heightPx = `${this.viewport.lineHeight}px`;
    for (let line = startLineNumber; line <= endLineNumber; line++) {
      let lineEl = this.renderedMap.get(line);

      if (!lineEl) {
        lineEl = this.domPool.pop();
        if (!lineEl) {
          lineEl = document.createElement('div');
          lineEl.className = 'mythic-view-line';
        }
        lineEl.style.height = heightPx;
        lineEl.style.lineHeight = heightPx;
        lineEl.style.top = `${this.viewport.getLineTop(line)}px`;

        this.renderLineContent(lineEl, line, buffer, provider, false);
        this.container.appendChild(lineEl);
        this.renderedMap.set(line, lineEl);
      }
    }
  }

  /**
   * Refresh currently rendered line contents (optionally scoped to a line range).
   */
  refresh(
    buffer: ITextBuffer | IViewLineDataProvider,
    tokensProvider?: ILineTokensProvider,
    fromLine?: number,
    toLine?: number
  ): void {
    const provider = tokensProvider ?? this.tokensProvider;
    const hasScope = fromLine !== undefined && toLine !== undefined;
    for (const [line, el] of this.renderedMap.entries()) {
      el.style.top = `${this.viewport.getLineTop(line)}px`;
      if (hasScope && (line < fromLine! || line > toLine!)) {
        continue;
      }
      this.renderLineContent(el, line, buffer, provider, !hasScope);
    }
  }

  /**
   * Refresh a single line's rendering (useful when Tree-sitter finishes an incremental update).
   */
  refreshLine(line: number, buffer: ITextBuffer | IViewLineDataProvider, tokensProvider?: ILineTokensProvider): void {
    const lineEl = this.renderedMap.get(line);
    if (lineEl) {
      const provider = tokensProvider ?? this.tokensProvider;
      this.renderLineContent(lineEl, line, buffer, provider, true);
    }
  }

  /**
   * Flush all DOM line nodes.
   */
  flush(): void {
    for (const el of this.renderedMap.values()) {
      if (el.parentNode === this.container) {
        this.container.removeChild(el);
      }
    }
    this.renderedMap.clear();
    this.renderedMeta.clear();
    this.domPool.length = 0;
    this.spanPool.length = 0;
  }

  private clearLineChildren(lineEl: HTMLElement): void {
    const children = lineEl.childNodes;
    if (children && children.length > 0) {
      if (this.spanPool.length < RenderedLinesCollection.MAX_SPAN_POOL_SIZE) {
        for (let i = 0; i < children.length; i++) {
          const child = children[i] as any;
          if (child && (child.nodeType === 1 || typeof child.className === 'string')) {
            this.spanPool.push(child);
            if (this.spanPool.length >= RenderedLinesCollection.MAX_SPAN_POOL_SIZE) break;
          }
        }
      }
      if (typeof (lineEl as any).replaceChildren === 'function') {
        (lineEl as any).replaceChildren();
      } else {
        while (lineEl.childNodes.length > 0) {
          lineEl.removeChild(lineEl.childNodes[0]);
        }
      }
    }
  }

  private acquireSpan(className: string, textContent: string): HTMLElement {
    const span = this.spanPool.pop() ?? document.createElement('span');
    span.className = className;
    span.textContent = textContent;
    return span;
  }

  /**
   * Internal line content renderer supporting both plain text, tokenized spans,
   * and unexpected / unclosed bracket highlighting.
   * Derived from VS Code view line renderer and colorizedBracketPairsDecorationProvider.
   */
  private renderLineContent(
    lineEl: HTMLElement,
    line: number,
    buffer: ITextBuffer | IViewLineDataProvider,
    provider: ILineTokensProvider | null,
    checkDirty: boolean
  ): void {
    const text = buffer.getLineContent(line);

    const tokens = ('getLineTokens' in buffer && typeof (buffer as IViewLineDataProvider).getLineTokens === 'function')
      ? (buffer as IViewLineDataProvider).getLineTokens!(line)
      : (provider ? provider.getLineTokens(line) : undefined);

    const invalidBrackets = ('getInvalidBrackets' in buffer && typeof (buffer as IViewLineDataProvider).getInvalidBrackets === 'function')
      ? (buffer as IViewLineDataProvider).getInvalidBrackets!(line)
      : this.invalidBracketsMap.get(line);

    const isCollapsed = ('isLineCollapsed' in buffer && typeof (buffer as IViewLineDataProvider).isLineCollapsed === 'function')
      ? Boolean((buffer as IViewLineDataProvider).isLineCollapsed!(line))
      : false;

    if (checkDirty) {
      const prevMeta = this.renderedMeta.get(line);
      if (
        prevMeta &&
        prevMeta.text === text &&
        prevMeta.isCollapsed === isCollapsed &&
        shallowTokensEqual(prevMeta.tokens, tokens) &&
        shallowBracketsEqual(prevMeta.invalidBrackets, invalidBrackets)
      ) {
        return;
      }
    }

    this.renderedMeta.set(line, { text, tokens, invalidBrackets, isCollapsed });

    // Empty line: non-breaking space for line height preservation
    if (!text) {
      this.clearLineChildren(lineEl);
      if (isCollapsed) {
        const fragment = document.createDocumentFragment();
        fragment.appendChild(document.createTextNode('\u00a0'));
        fragment.appendChild(this.acquireSpan('mythic-inline-folded', '...'));
        if (typeof (lineEl as any).replaceChildren === 'function') {
          lineEl.replaceChildren(fragment);
        } else {
          lineEl.appendChild(fragment);
        }
      } else {
        lineEl.textContent = '\u00a0';
      }
      return;
    }

    // Fast path: no tokens and no invalid brackets for this line, render plain text directly
    if ((!tokens || tokens.length === 0) && (!invalidBrackets || invalidBrackets.length === 0)) {
      this.clearLineChildren(lineEl);
      if (isCollapsed) {
        const fragment = document.createDocumentFragment();
        fragment.appendChild(document.createTextNode(text));
        fragment.appendChild(this.acquireSpan('mythic-inline-folded', '...'));
        if (typeof (lineEl as any).replaceChildren === 'function') {
          lineEl.replaceChildren(fragment);
        } else {
          lineEl.appendChild(fragment);
        }
      } else {
        lineEl.textContent = text;
      }
      return;
    }

    const len = text.length;

    // Fast linear path when tokens are sorted/non-overlapping and there are no invalid brackets
    if (tokens && tokens.length > 0 && (!invalidBrackets || invalidBrackets.length === 0)) {
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      let validLinear = true;
      for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const tStart = t.startIndex < 0 ? 0 : (t.startIndex > len ? len : t.startIndex);
        const tEnd = t.endIndex < 0 ? 0 : (t.endIndex > len ? len : t.endIndex);
        if (tStart < cursor) {
          validLinear = false;
          break;
        }
        if (tEnd <= tStart) continue;

        if (tStart > cursor) {
          fragment.appendChild(document.createTextNode(text.slice(cursor, tStart)));
        }
        fragment.appendChild(this.acquireSpan(RenderedLinesCollection.getTokenClassName(t.type), text.slice(tStart, tEnd)));
        cursor = tEnd;
      }
      if (validLinear) {
        if (cursor < len) {
          fragment.appendChild(document.createTextNode(text.slice(cursor, len)));
        }
        if (isCollapsed) {
          fragment.appendChild(this.acquireSpan('mythic-inline-folded', '...'));
        }
        this.clearLineChildren(lineEl);
        if (typeof (lineEl as any).replaceChildren === 'function') {
          lineEl.replaceChildren(fragment);
        } else {
          lineEl.appendChild(fragment);
        }
        return;
      }
      // Overlap fallback: return any spans created in partial fragment back to spanPool
      if (fragment.childNodes) {
        for (let i = 0; i < fragment.childNodes.length; i++) {
          const child = fragment.childNodes[i] as any;
          if (child && (child.nodeType === 1 || typeof child.className === 'string') && this.spanPool.length < RenderedLinesCollection.MAX_SPAN_POOL_SIZE) {
            this.spanPool.push(child);
          }
        }
      }
    }

    const boundarySet = new Set<number>([0, len]);

    if (tokens) {
      for (const t of tokens) {
        boundarySet.add(Math.max(0, Math.min(len, t.startIndex)));
        boundarySet.add(Math.max(0, Math.min(len, t.endIndex)));
      }
    }

    if (invalidBrackets) {
      for (const b of invalidBrackets) {
        // Convert 1-based columns to 0-based character offsets
        const startOffset = Math.max(0, Math.min(len, b.range.startColumn - 1));
        const endOffset = Math.max(0, Math.min(len, b.range.endColumn - 1));
        boundarySet.add(startOffset);
        boundarySet.add(endOffset);
      }
    }

    const boundaries = Array.from(boundarySet).sort((a, b) => a - b);
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < boundaries.length - 1; i++) {
      const start = boundaries[i];
      const end = boundaries[i + 1];
      if (start >= end) {
        continue;
      }

      const sliceText = text.slice(start, end);
      if (!sliceText) {
        continue;
      }

      // Check if this slice falls within an invalid bracket
      const isInvalid = invalidBrackets?.some(b => {
        const bStart = b.range.startColumn - 1;
        const bEnd = b.range.endColumn - 1;
        return start >= bStart && end <= bEnd;
      }) ?? false;

      // Find the covering token if any (taking the latest / most specific if overlapping)
      let tokenType: string | undefined;
      if (tokens) {
        for (const t of tokens) {
          if (start >= t.startIndex && end <= t.endIndex) {
            tokenType = t.type;
            break;
          }
        }
      }

      if (isInvalid || tokenType) {
        let className = tokenType ? RenderedLinesCollection.getTokenClassName(tokenType) : '';

        if (isInvalid) {
          // Faithfully matches VS Code colorizedBracketPairsDecorationProvider:
          // 'unexpected-closing-bracket' class applied to invalid bracket
          className = className
            ? `${className} unexpected-closing-bracket mtk-unexpected-closing-bracket`
            : 'unexpected-closing-bracket mtk-unexpected-closing-bracket';
        }

        fragment.appendChild(this.acquireSpan(className, sliceText));
      } else {
        fragment.appendChild(document.createTextNode(sliceText));
      }
    }

    if (isCollapsed) {
      fragment.appendChild(this.acquireSpan('mythic-inline-folded', '...'));
    }

    this.clearLineChildren(lineEl);
    if (typeof (lineEl as any).replaceChildren === 'function') {
      lineEl.replaceChildren(fragment);
    } else {
      lineEl.appendChild(fragment);
    }
  }
}
