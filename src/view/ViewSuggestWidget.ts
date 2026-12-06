/**
 * Mythic Editor - View Suggest Widget (VS Code-faithful Suggest UI)
 *
 * Grounded in VS Code:
 * - vs/editor/contrib/suggest/browser/suggestWidget.ts
 * - vs/editor/contrib/suggest/browser/suggestWidgetRenderer.ts
 * - vs/editor/contrib/suggest/browser/suggestWidgetDetails.ts
 * - vs/editor/contrib/suggest/browser/suggestWidgetStatus.ts
 */

import { Position } from '../core/model/Position';
import { IDisposable, SimpleEmitter } from '../core/suggest/CancellationToken';
import {
  CompletionItemKind,
  CompletionItemTag,
  ResolvedCompletionItem
} from '../core/suggest/CompletionTypes';
import { getMatchRanges } from '../core/suggest/FuzzyScorer';
import {
  createChevronRightIcon,
  createCloseIcon,
  createSymbolIconElement,
  extractColorFromCompletion
} from './SuggestIcons';
import { renderMarkdownToElement } from './SuggestMarkdown';

export interface ISuggestFontInfo {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly lineHeight: number;
}

export interface ISuggestWidgetOptions {
  readonly showIcons?: boolean;
  readonly showInlineDetails?: boolean;
  readonly showStatusBar?: boolean;
}

export interface ISuggestWidgetHost {
  getScrolledVisiblePosition(pos: Position): { top: number; left: number; height: number } | null;
  getViewportBounds(): { width: number; height: number };
  getFontInfo?(): ISuggestFontInfo;
  getSuggestOptions?(): ISuggestWidgetOptions;
}

const DEFAULT_WIDTH = 430;
const MIN_WIDTH = 220;
const DEFAULT_ROW_HEIGHT = 22;
const COMPACT_MIN_ROW_HEIGHT = 26;
const MAX_VISIBLE_ROWS_DESKTOP = 12;
const MAX_VISIBLE_ROWS_COMPACT = 6;
const STATUS_BAR_HEIGHT = 22;
const DETAILS_DEFAULT_WIDTH = 330;
const DETAILS_MIN_WIDTH = 220;
const DETAILS_MAX_HEIGHT = 280;
const TOUCH_SCROLL_THRESHOLD_PX = 8;

function stripNewLines(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

function getDocText(doc: ResolvedCompletionItem['completion']['documentation']): string {
  if (!doc) {
    return '';
  }
  return typeof doc === 'string' ? doc : doc.value;
}

function canExpandItem(item: ResolvedCompletionItem | undefined): boolean {
  if (!item) {
    return false;
  }
  const { detail, documentation, label } = item.completion;
  const labelStr = typeof label === 'string' ? label : label?.label;
  return Boolean(getDocText(documentation) || (detail && detail !== labelStr));
}

function toggleClass(el: HTMLElement, token: string, force: boolean): void {
  const cl = el.classList as DOMTokenList | undefined;
  if (!cl) {
    return;
  }
  if (typeof cl.toggle === 'function') {
    cl.toggle(token, force);
  } else if (force) {
    cl.add?.(token);
  } else {
    cl.remove?.(token);
  }
}

export class ViewSuggestWidget implements IDisposable {
  readonly element: HTMLElement;
  private readonly _messageEl: HTMLElement;
  private readonly _listEl: HTMLElement;
  private readonly _spacerEl: HTMLElement;
  private readonly _rowsEl: HTMLElement;
  private readonly _statusBarEl: HTMLElement;
  private readonly _statusLeftEl: HTMLElement;
  private readonly _statusRightBtn: HTMLButtonElement;
  private readonly _resizeSashEl: HTMLElement;

  private readonly _detailsEl: HTMLElement;
  private readonly _detailsScrollEl: HTMLElement;
  private readonly _detailsHeaderEl: HTMLElement;
  private readonly _detailsTitleEl: HTMLElement;
  private readonly _detailsCloseBtn: HTMLButtonElement;
  private readonly _detailsBodyEl: HTMLElement;

  private readonly _onDidSelect = new SimpleEmitter<number>();
  private readonly _onDidFocus = new SimpleEmitter<number>();
  private readonly _onDidToggleDetails = new SimpleEmitter<boolean>();

  readonly onDidSelect = this._onDidSelect.event;
  readonly onDidFocus = this._onDidFocus.event;
  readonly onDidToggleDetails = this._onDidToggleDetails.event;

  private _items: ResolvedCompletionItem[] = [];
  private _focusedIndex = 0;
  private _isVisible = false;
  private _isMessageMode = false;
  private _showDetails = false;
  private _anchorPos: Position | null = null;
  private _lockedPlacement: 'below' | 'above' | null = null;

  private _userWidth: number | null = null;
  private _userHeight: number | null = null;
  private _widgetLeft = 0;
  private _widgetTop = 0;
  private _widgetWidth = DEFAULT_WIDTH;
  private _widgetHeight = DEFAULT_ROW_HEIGHT * 6;

  private _touchStartX = 0;
  private _touchStartY = 0;
  private _touchMoved = false;
  private _touchedIndex = -1;

  private _resizeCleanup: (() => void) | null = null;

  constructor(
    private readonly _rootElement: HTMLElement,
    private readonly _host: ISuggestWidgetHost
  ) {
    this.element = document.createElement('div');
    this.element.className = 'mythic-suggest-widget';
    this.element.setAttribute('role', 'listbox');
    this.element.setAttribute('aria-label', 'Suggestions');
    this.element.style.display = 'none';

    this._messageEl = document.createElement('div');
    this._messageEl.className = 'mythic-suggest-message';
    this._messageEl.style.display = 'none';

    this._listEl = document.createElement('div');
    this._listEl.className = 'mythic-suggest-list';

    this._spacerEl = document.createElement('div');
    this._spacerEl.className = 'mythic-suggest-scroll-spacer';

    this._rowsEl = document.createElement('div');
    this._rowsEl.className = 'mythic-suggest-rows';

    this._listEl.appendChild(this._spacerEl);
    this._spacerEl.appendChild(this._rowsEl);

    this._statusBarEl = document.createElement('div');
    this._statusBarEl.className = 'mythic-suggest-status-bar';

    this._statusLeftEl = document.createElement('div');
    this._statusLeftEl.className = 'mythic-suggest-status-left';
    this._statusLeftEl.textContent = 'Tab / Enter Insert';

    const statusRightEl = document.createElement('div');
    statusRightEl.className = 'mythic-suggest-status-right';

    this._statusRightBtn = document.createElement('button');
    this._statusRightBtn.type = 'button';
    this._statusRightBtn.className = 'mythic-suggest-status-action';
    this._statusRightBtn.textContent = 'Read More';
    this._statusRightBtn.setAttribute('aria-label', 'Toggle suggestion details');
    statusRightEl.appendChild(this._statusRightBtn);

    this._statusBarEl.appendChild(this._statusLeftEl);
    this._statusBarEl.appendChild(statusRightEl);

    this._resizeSashEl = document.createElement('div');
    this._resizeSashEl.className = 'mythic-suggest-resize-sash';
    this._resizeSashEl.setAttribute('aria-hidden', 'true');

    this.element.appendChild(this._messageEl);
    this.element.appendChild(this._listEl);
    this.element.appendChild(this._statusBarEl);
    this.element.appendChild(this._resizeSashEl);

    // Floating VS Code-style Details Overlay (sibling to suggest widget)
    this._detailsEl = document.createElement('div');
    this._detailsEl.className = 'mythic-suggest-details';
    this._detailsEl.setAttribute('role', 'region');
    this._detailsEl.setAttribute('aria-label', 'Suggestion details');
    this._detailsEl.style.display = 'none';

    this._detailsScrollEl = document.createElement('div');
    this._detailsScrollEl.className = 'mythic-suggest-details-scroll';

    this._detailsHeaderEl = document.createElement('div');
    this._detailsHeaderEl.className = 'mythic-suggest-details-header';

    this._detailsTitleEl = document.createElement('p');
    this._detailsTitleEl.className = 'mythic-suggest-details-type';

    this._detailsCloseBtn = document.createElement('button');
    this._detailsCloseBtn.type = 'button';
    this._detailsCloseBtn.className = 'mythic-suggest-details-close';
    this._detailsCloseBtn.setAttribute('aria-label', 'Close details');
    this._detailsCloseBtn.title = 'Close';
    this._detailsCloseBtn.appendChild(createCloseIcon());

    this._detailsHeaderEl.appendChild(this._detailsTitleEl);
    this._detailsHeaderEl.appendChild(this._detailsCloseBtn);

    this._detailsBodyEl = document.createElement('div');
    this._detailsBodyEl.className = 'mythic-suggest-details-docs';

    this._detailsScrollEl.appendChild(this._detailsHeaderEl);
    this._detailsScrollEl.appendChild(this._detailsBodyEl);
    this._detailsEl.appendChild(this._detailsScrollEl);

    this._rootElement.appendChild(this.element);
    this._rootElement.appendChild(this._detailsEl);

    this._applyHostOptions();
    this._bindEvents();
  }

  get isVisible(): boolean {
    return this._isVisible;
  }

  get focusedIndex(): number {
    return this._focusedIndex;
  }

  get placement(): 'below' | 'above' | null {
    return this._lockedPlacement;
  }

  get detailsVisible(): boolean {
    return this._showDetails;
  }

  refreshOptions(): void {
    this._applyHostOptions();
    if (this._isVisible && !this._isMessageMode && this._items.length > 0) {
      this._renderVisibleRows();
      this._updatePosition();
      this.updateFocusedDetails(this._items[this._focusedIndex]);
    }
  }

  showLoading(anchorPos: Position): void {
    this._showMessage('Loading...', anchorPos);
  }

  showEmpty(anchorPos: Position): void {
    this._showMessage('No suggestions.', anchorPos);
  }

  show(items: ResolvedCompletionItem[], activeIndex: number, anchorPos: Position): void {
    const wasVisible = this._isVisible;
    if (!wasVisible) {
      this._lockedPlacement = null;
      this._listEl.scrollTop = 0;
    }
    this._isVisible = true;
    this._isMessageMode = false;
    this._messageEl.style.display = 'none';
    this._listEl.style.display = 'block';
    this.element.classList.remove('message');
    this.element.style.display = 'flex';
    this.element.classList.add('visible');
    this._applyHostOptions();
    this.updateItems(items, activeIndex, anchorPos);
  }

  updateItems(items: ResolvedCompletionItem[], activeIndex: number, anchorPos: Position): void {
    this._items = items;
    this._anchorPos = anchorPos.clone();

    if (items.length === 0) {
      this.hide();
      return;
    }

    const rowHeight = this._getRowHeight();
    const clampedIndex = Math.max(0, Math.min(activeIndex, items.length - 1));
    this._focusedIndex = clampedIndex;

    this._spacerEl.style.height = `${items.length * rowHeight}px`;
    this._revealIndex(clampedIndex);
    this._renderVisibleRows();
    this._updatePosition();
    this.updateFocusedDetails(items[clampedIndex]);
    this._onDidFocus.fire(clampedIndex);
  }

  hide(): void {
    if (!this._isVisible) {
      return;
    }
    this._isVisible = false;
    this._isMessageMode = false;
    this._items = [];
    this._focusedIndex = 0;
    this._anchorPos = null;
    this._lockedPlacement = null;
    this.element.style.display = 'none';
    this.element.classList.remove('visible', 'message', 'shows-details', 'docs-side');
    this.element.removeAttribute('aria-activedescendant');
    this._detailsEl.style.display = 'none';
    this._clearRows();
  }

  selectNext(): void {
    if (!this._isVisible || this._items.length === 0) {
      return;
    }
    const next = (this._focusedIndex + 1) % this._items.length;
    this.setFocusedIndex(next);
  }

  selectPrev(): void {
    if (!this._isVisible || this._items.length === 0) {
      return;
    }
    const prev = (this._focusedIndex - 1 + this._items.length) % this._items.length;
    this.setFocusedIndex(prev);
  }

  selectNextPage(): void {
    if (!this._isVisible || this._items.length === 0) {
      return;
    }
    const step = this._getMaxVisibleRows();
    const next = Math.min(this._items.length - 1, this._focusedIndex + step);
    this.setFocusedIndex(next);
  }

  selectPrevPage(): void {
    if (!this._isVisible || this._items.length === 0) {
      return;
    }
    const step = this._getMaxVisibleRows();
    const prev = Math.max(0, this._focusedIndex - step);
    this.setFocusedIndex(prev);
  }

  setFocusedIndex(index: number): void {
    if (!this._isVisible || this._items.length === 0) {
      return;
    }
    const clamped = Math.max(0, Math.min(index, this._items.length - 1));
    this._focusedIndex = clamped;
    this._revealIndex(clamped);
    this._renderVisibleRows();
    this.updateFocusedDetails(this._items[clamped]);
    this._onDidFocus.fire(clamped);
  }

  toggleDetails(force?: boolean): void {
    this._showDetails = force !== undefined ? force : !this._showDetails;
    this.updateFocusedDetails(this._items[this._focusedIndex]);
    this._updatePosition();
    this._onDidToggleDetails.fire(this._showDetails);
  }

  updateFocusedDetails(item: ResolvedCompletionItem | undefined): void {
    const expandable = canExpandItem(item);
    this._statusRightBtn.style.display = expandable ? 'inline-flex' : 'none';
    this._statusRightBtn.textContent = this._showDetails ? 'Read Less' : 'Read More';

    if (!this._showDetails || !expandable || !item) {
      this._detailsEl.style.display = 'none';
      this.element.classList.remove('shows-details', 'docs-side');
      return;
    }

    const detail = item.completion.detail;
    const documentation = item.completion.documentation;
    const docText = getDocText(documentation);

    if (detail) {
      this._detailsTitleEl.textContent = detail;
      this._detailsTitleEl.title = detail;
      this._detailsHeaderEl.classList.remove('no-type');
      this._detailsTitleEl.style.display = 'block';
    } else {
      this._detailsTitleEl.textContent = '';
      this._detailsTitleEl.title = '';
      this._detailsHeaderEl.classList.add('no-type');
      this._detailsTitleEl.style.display = 'none';
    }

    while (this._detailsBodyEl.firstChild) {
      this._detailsBodyEl.removeChild(this._detailsBodyEl.firstChild);
    }

    if (docText) {
      if (typeof documentation !== 'string') {
        this._detailsBodyEl.classList.add('markdown-docs');
        renderMarkdownToElement(this._detailsBodyEl, docText);
      } else {
        this._detailsBodyEl.classList.remove('markdown-docs');
        this._detailsBodyEl.textContent = docText;
      }
      this._detailsBodyEl.style.display = 'block';
    } else {
      this._detailsBodyEl.classList.remove('markdown-docs');
      this._detailsBodyEl.style.display = 'none';
    }

    toggleClass(this._detailsEl, 'detail-and-doc', Boolean(detail && docText));
    this.element.classList.add('shows-details');
    this._detailsEl.style.display = 'flex';
    this._positionDetails();
  }

  reposition(): void {
    if (this._isVisible && this._anchorPos) {
      this._updatePosition();
    }
  }

  dispose(): void {
    this.hide();
    this._resizeCleanup?.();
    this._resizeCleanup = null;
    this._onDidSelect.dispose();
    this._onDidFocus.dispose();
    this._onDidToggleDetails.dispose();
    if (this.element.parentNode) {
      this.element.parentNode.removeChild(this.element);
    }
    if (this._detailsEl.parentNode) {
      this._detailsEl.parentNode.removeChild(this._detailsEl);
    }
  }

  private _showMessage(text: string, anchorPos: Position): void {
    this._lockedPlacement = null;
    this._isVisible = true;
    this._isMessageMode = true;
    this._items = [];
    this._anchorPos = anchorPos.clone();

    this._messageEl.textContent = text;
    this._messageEl.style.display = 'block';
    this._listEl.style.display = 'none';
    this._statusBarEl.style.display = 'none';
    this._detailsEl.style.display = 'none';
    this.element.classList.add('message', 'visible');
    this.element.classList.remove('shows-details', 'docs-side');
    this.element.style.display = 'flex';

    this._applyHostOptions();
    this._updatePosition();
  }

  private _applyHostOptions(): void {
    const opts = this._host.getSuggestOptions?.() ?? {};
    const showIcons = opts.showIcons !== false;
    const showInlineDetails = opts.showInlineDetails !== false;
    const showStatusBar = opts.showStatusBar !== false;

    toggleClass(this.element, 'no-icons', !showIcons);
    toggleClass(this.element, 'no-inline-details', !showInlineDetails);
    toggleClass(this.element, 'with-status-bar', showStatusBar && !this._isMessageMode);
    this._statusBarEl.style.display = showStatusBar && !this._isMessageMode ? 'flex' : 'none';

    const fontInfo = this._host.getFontInfo?.();
    if (fontInfo) {
      const rowHeight = this._getRowHeight();
      this.element.style.setProperty?.('--mythic-suggest-font-family', fontInfo.fontFamily);
      this.element.style.setProperty?.('--mythic-suggest-font-size', `${fontInfo.fontSize}px`);
      this.element.style.setProperty?.('--mythic-suggest-line-height', `${rowHeight}px`);
      this._detailsEl.style.setProperty?.('--mythic-suggest-font-family', fontInfo.fontFamily);
      this._detailsEl.style.setProperty?.('--mythic-suggest-font-size', `${Math.max(12, fontInfo.fontSize - 1)}px`);
    }
  }

  private _isCompactViewport(): boolean {
    const viewport = this._host.getViewportBounds();
    return viewport.height < 420 || viewport.width < 600;
  }

  private _getRowHeight(): number {
    const fontInfo = this._host.getFontInfo?.();
    const base = fontInfo
      ? Math.max(20, Math.min(28, Math.round(fontInfo.lineHeight)))
      : DEFAULT_ROW_HEIGHT;
    return this._isCompactViewport() ? Math.max(base, COMPACT_MIN_ROW_HEIGHT) : base;
  }

  private _getStatusBarHeight(): number {
    if (this._isMessageMode) {
      return 0;
    }
    const opts = this._host.getSuggestOptions?.();
    return opts?.showStatusBar === false ? 0 : STATUS_BAR_HEIGHT;
  }

  private _getMaxVisibleRows(): number {
    return this._isCompactViewport() ? MAX_VISIBLE_ROWS_COMPACT : MAX_VISIBLE_ROWS_DESKTOP;
  }

  private _getMaxListHeight(): number {
    const rowHeight = this._getRowHeight();
    const contentHeight = this._items.length * rowHeight;
    if (this._userHeight !== null) {
      const desiredList = Math.max(rowHeight, this._userHeight - this._getStatusBarHeight() - 2);
      return Math.min(contentHeight, desiredList);
    }
    return Math.min(contentHeight, this._getMaxVisibleRows() * rowHeight);
  }

  private _revealIndex(index: number): void {
    const rowHeight = this._getRowHeight();
    const listHeight = this._getMaxListHeight();
    this._listEl.style.maxHeight = `${listHeight}px`;
    this._listEl.style.height = `${listHeight}px`;

    const itemTop = index * rowHeight;
    const itemBottom = itemTop + rowHeight;
    const scrollTop = this._listEl.scrollTop || 0;

    if (itemTop < scrollTop) {
      this._listEl.scrollTop = itemTop;
    } else if (itemBottom > scrollTop + listHeight) {
      this._listEl.scrollTop = Math.max(0, itemBottom - listHeight);
    }
  }

  private _renderVisibleRows(): void {
    const rowHeight = this._getRowHeight();
    const listHeight = this._getMaxListHeight();
    const scrollTop = this._listEl.scrollTop || 0;

    const startIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - 1);
    const endIdx = Math.min(
      this._items.length,
      Math.ceil((scrollTop + listHeight) / rowHeight) + 2
    );

    this._rowsEl.style.transform = `translate3d(0, ${startIdx * rowHeight}px, 0)`;
    this._clearRows();

    for (let i = startIdx; i < endIdx; i++) {
      const item = this._items[i];
      const row = this._createRowElement(item, i, i === this._focusedIndex, rowHeight);
      this._rowsEl.appendChild(row);
    }

    const activeId = `mythic-suggest-row-${this._focusedIndex}`;
    this.element.setAttribute('aria-activedescendant', activeId);
  }

  private _clearRows(): void {
    while (this._rowsEl.firstChild) {
      this._rowsEl.removeChild(this._rowsEl.firstChild);
    }
  }

  private _createRowElement(
    item: ResolvedCompletionItem,
    index: number,
    isFocused: boolean,
    rowHeight: number
  ): HTMLElement {
    const isStringLabel = typeof item.completion.label === 'string';
    const isDeprecated = Boolean(
      item.completion.tags && item.completion.tags.includes(CompletionItemTag.Deprecated)
    );

    const row = document.createElement('div');
    const classes = ['mythic-suggest-row'];
    if (isFocused) {
      classes.push('focused');
    }
    if (isStringLabel) {
      classes.push('string-label');
    }
    if (isDeprecated) {
      classes.push('deprecated');
    }
    row.className = classes.join(' ');
    row.id = `mythic-suggest-row-${index}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', isFocused ? 'true' : 'false');
    row.dataset.index = String(index);
    row.style.height = `${rowHeight}px`;
    row.style.lineHeight = `${rowHeight}px`;

    const contents = document.createElement('div');
    contents.className = 'mythic-suggest-contents';

    const main = document.createElement('div');
    main.className = 'mythic-suggest-main';

    const colorValue = extractColorFromCompletion(item);
    if (colorValue) {
      const colorIcon = document.createElement('span');
      colorIcon.className = 'mythic-suggest-icon customcolor';
      colorIcon.setAttribute('aria-hidden', 'true');
      const swatch = document.createElement('span');
      swatch.className = 'mythic-suggest-colorspan';
      swatch.style.backgroundColor = colorValue;
      colorIcon.appendChild(swatch);
      main.appendChild(colorIcon);
    } else {
      main.appendChild(createSymbolIconElement(item.completion.kind ?? CompletionItemKind.Text));
    }

    const left = document.createElement('span');
    left.className = 'mythic-suggest-left';

    const labelEl = document.createElement('span');
    labelEl.className = 'mythic-suggest-label';
    const matches = isDeprecated ? [] : getMatchRanges(item.score);
    this._appendHighlightedLabel(labelEl, item.textLabel, matches);
    left.appendChild(labelEl);

    if (!isStringLabel && typeof item.completion.label !== 'string') {
      if (item.completion.label.detail) {
        const sigEl = document.createElement('span');
        sigEl.className = 'mythic-suggest-signature';
        sigEl.textContent = stripNewLines(item.completion.label.detail);
        left.appendChild(sigEl);
      }
      if (item.completion.label.description) {
        const qualEl = document.createElement('span');
        qualEl.className = 'mythic-suggest-qualifier';
        qualEl.textContent = stripNewLines(item.completion.label.description);
        left.appendChild(qualEl);
      }
    }

    const right = document.createElement('span');
    right.className = 'mythic-suggest-right';

    const inlineDetailText = isStringLabel
      ? stripNewLines(item.completion.detail ?? '')
      : stripNewLines(item.completion.label && typeof item.completion.label !== 'string' ? (item.completion.label.description ?? '') : '');

    const detailEl = document.createElement('span');
    detailEl.className = 'mythic-suggest-detail';
    detailEl.textContent = inlineDetailText;
    right.appendChild(detailEl);

    if (canExpandItem(item)) {
      right.classList.add('can-expand-details');
      const readMore = document.createElement('span');
      readMore.className = 'mythic-suggest-readmore';
      readMore.title = 'Read More';
      readMore.setAttribute('role', 'button');
      readMore.setAttribute('aria-label', 'Read More');
      readMore.appendChild(createChevronRightIcon());
      right.appendChild(readMore);
    }

    main.appendChild(left);
    main.appendChild(right);
    contents.appendChild(main);
    row.appendChild(contents);

    return row;
  }

  private _appendHighlightedLabel(
    container: HTMLElement,
    label: string,
    matches: Array<{ start: number; end: number }>
  ): void {
    if (matches.length === 0) {
      container.textContent = label;
      return;
    }

    let cursor = 0;
    for (const span of matches) {
      const start = Math.max(cursor, Math.min(span.start, label.length));
      const end = Math.max(start, Math.min(span.end, label.length));
      if (start > cursor) {
        container.appendChild(document.createTextNode(label.slice(cursor, start)));
      }
      if (end > start) {
        const mark = document.createElement('span');
        mark.className = 'mythic-suggest-highlight';
        mark.textContent = label.slice(start, end);
        container.appendChild(mark);
      }
      cursor = end;
    }

    if (cursor < label.length) {
      container.appendChild(document.createTextNode(label.slice(cursor)));
    }
  }

  private _computePreferredWidth(maxWidth: number): number {
    if (this._isMessageMode) {
      return Math.min(maxWidth, Math.round(DEFAULT_WIDTH / 2));
    }
    const baseWidth = this._isCompactViewport() ? Math.min(340, maxWidth) : Math.min(DEFAULT_WIDTH, maxWidth);
    return Math.max(MIN_WIDTH, baseWidth);
  }

  private _updatePosition(): void {
    if (!this._anchorPos) {
      return;
    }
    const anchor = this._host.getScrolledVisiblePosition(this._anchorPos);
    if (!anchor) {
      return;
    }

    const viewport = this._host.getViewportBounds();
    const maxWidthCap = this._userWidth !== null ? Math.max(DEFAULT_WIDTH, this._userWidth) : DEFAULT_WIDTH;
    const maxWidth = Math.min(maxWidthCap, Math.max(MIN_WIDTH, viewport.width - 16));
    this.element.style.maxWidth = `${maxWidth}px`;

    const targetWidth = Math.min(maxWidth, Math.max(MIN_WIDTH, this._userWidth ?? this._computePreferredWidth(maxWidth)));
    this.element.style.width = `${targetWidth}px`;

    const widgetWidth = Math.min(maxWidth, Math.max(MIN_WIDTH, this.element.offsetWidth || targetWidth));

    const rowHeight = this._getRowHeight();
    const listHeight = this._isMessageMode ? rowHeight : this._getMaxListHeight();
    const statusHeight = this._getStatusBarHeight();
    const widgetHeight = listHeight + statusHeight + 2;

    const spaceBelow = viewport.height - (anchor.top + anchor.height + 2);
    const spaceAbove = anchor.top - 2;

    // Lock above/below placement for the duration of the open session to prevent vertical jitter
    if (this._lockedPlacement === null) {
      if (spaceBelow < widgetHeight && spaceAbove > spaceBelow) {
        this._lockedPlacement = 'above';
      } else {
        this._lockedPlacement = 'below';
      }
    }

    const top =
      this._lockedPlacement === 'above'
        ? Math.max(4, anchor.top - widgetHeight - 2)
        : Math.max(4, Math.min(anchor.top + anchor.height + 2, Math.max(4, viewport.height - widgetHeight - 4)));

    const left = Math.max(8, Math.min(anchor.left, Math.max(8, viewport.width - widgetWidth - 8)));

    this._widgetLeft = left;
    this._widgetTop = top;
    this._widgetWidth = widgetWidth;
    this._widgetHeight = widgetHeight;

    toggleClass(this.element, 'above', this._lockedPlacement === 'above');
    toggleClass(this.element, 'below', this._lockedPlacement === 'below');
    this.element.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;

    if (this._showDetails && this._detailsEl.style.display !== 'none') {
      this._positionDetails();
    }
  }

  private _positionDetails(): void {
    const viewport = this._host.getViewportBounds();
    const padding = 8;

    const eastSpace = viewport.width - (this._widgetLeft + this._widgetWidth + padding);
    const westSpace = this._widgetLeft - padding;
    const southSpace = viewport.height - (this._widgetTop + this._widgetHeight + padding);
    const northSpace = this._widgetTop - padding;

    let detailsLeft = this._widgetLeft;
    let detailsTop = this._widgetTop;
    let detailsWidth = Math.min(DETAILS_DEFAULT_WIDTH, Math.max(DETAILS_MIN_WIDTH, viewport.width - padding * 2));
    let detailsMaxHeight = Math.min(DETAILS_MAX_HEIGHT, Math.max(80, viewport.height - padding * 2));
    let isSide = false;

    if (eastSpace >= DETAILS_MIN_WIDTH) {
      // Dock on right (East) of suggest widget, aligned to top edge
      isSide = true;
      detailsWidth = Math.min(DETAILS_DEFAULT_WIDTH, eastSpace);
      detailsLeft = this._widgetLeft + this._widgetWidth - 1;
      detailsMaxHeight = Math.min(DETAILS_MAX_HEIGHT, Math.max(80, viewport.height - this._widgetTop - padding));
      detailsTop = Math.max(padding, Math.min(this._widgetTop, viewport.height - detailsMaxHeight - padding));
    } else if (westSpace >= DETAILS_MIN_WIDTH) {
      // Dock on left (West) of suggest widget
      isSide = true;
      detailsWidth = Math.min(DETAILS_DEFAULT_WIDTH, westSpace);
      detailsLeft = Math.max(padding, this._widgetLeft - detailsWidth + 1);
      detailsMaxHeight = Math.min(DETAILS_MAX_HEIGHT, Math.max(80, viewport.height - this._widgetTop - padding));
      detailsTop = Math.max(padding, Math.min(this._widgetTop, viewport.height - detailsMaxHeight - padding));
    } else if (this._lockedPlacement !== 'above' && (southSpace >= 90 || southSpace >= northSpace)) {
      // Dock below (South) suggest widget (e.g., compact mobile screens)
      detailsWidth = this._widgetWidth;
      detailsLeft = this._widgetLeft;
      detailsTop = this._widgetTop + this._widgetHeight - 1;
      detailsMaxHeight = Math.min(200, Math.max(72, southSpace));
    } else {
      // Dock above (North) suggest widget
      detailsWidth = this._widgetWidth;
      detailsLeft = this._widgetLeft;
      detailsMaxHeight = Math.min(200, Math.max(72, northSpace));
      detailsTop = Math.max(padding, this._widgetTop - detailsMaxHeight + 1);
    }

    toggleClass(this.element, 'docs-side', isSide);
    this._detailsEl.style.width = `${Math.round(detailsWidth)}px`;
    this._detailsEl.style.maxHeight = `${Math.round(detailsMaxHeight)}px`;
    this._detailsEl.style.transform = `translate3d(${Math.round(detailsLeft)}px, ${Math.round(detailsTop)}px, 0)`;
  }

  private _findClosestClass(target: EventTarget | null, className: string): HTMLElement | null {
    let el = target as HTMLElement | null;
    while (el && el !== this.element && el !== this._detailsEl) {
      if (el.classList && el.classList.contains(className)) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  private _findRowIndexFromTarget(target: EventTarget | null): number {
    let el = target as HTMLElement | null;
    while (el && el !== this.element) {
      if (el.dataset && typeof el.dataset.index === 'string') {
        const idx = Number(el.dataset.index);
        return Number.isInteger(idx) ? idx : -1;
      }
      el = el.parentElement;
    }
    return -1;
  }

  private _isDetailsToggleTarget(target: EventTarget | null): boolean {
    if (target === this._statusRightBtn) {
      return true;
    }
    return (
      this._findClosestClass(target, 'mythic-suggest-readmore') !== null ||
      this._findClosestClass(target, 'mythic-suggest-status-action') !== null
    );
  }

  private _bindEvents(): void {
    // Prevent blurring InputController.textArea (which would dismiss soft keyboard)
    this.element.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.target === this._resizeSashEl) {
        this._startResizeDrag(e);
      }
    });

    this.element.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      if (this._isDetailsToggleTarget(e.target)) {
        this.toggleDetails();
        return;
      }
      if (this._findClosestClass(e.target, 'mythic-suggest-status-bar') || e.target === this._statusBarEl) {
        return;
      }
      const idx = this._findRowIndexFromTarget(e.target);
      if (idx >= 0) {
        this.setFocusedIndex(idx);
        this._onDidSelect.fire(idx);
      }
    });

    this.element.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        e.stopPropagation();
        if (e.touches.length > 0) {
          this._touchStartX = e.touches[0].clientX;
          this._touchStartY = e.touches[0].clientY;
          this._touchMoved = false;
          this._touchedIndex = this._findRowIndexFromTarget(e.target);
        }
      },
      { passive: true }
    );

    this.element.addEventListener(
      'touchmove',
      (e: TouchEvent) => {
        e.stopPropagation();
        if (e.touches.length > 0) {
          const dx = Math.abs(e.touches[0].clientX - this._touchStartX);
          const dy = Math.abs(e.touches[0].clientY - this._touchStartY);
          if (dx > TOUCH_SCROLL_THRESHOLD_PX || dy > TOUCH_SCROLL_THRESHOLD_PX) {
            this._touchMoved = true;
          }
        }
      },
      { passive: true }
    );

    this.element.addEventListener('touchend', (e: TouchEvent) => {
      e.stopPropagation();
      if (this._touchMoved) {
        this._touchedIndex = -1;
        return;
      }
      if (this._isDetailsToggleTarget(e.target)) {
        e.preventDefault();
        this.toggleDetails();
        this._touchedIndex = -1;
        return;
      }
      if (this._touchedIndex >= 0) {
        e.preventDefault();
        const idx = this._touchedIndex;
        this._touchedIndex = -1;
        this.setFocusedIndex(idx);
        this._onDidSelect.fire(idx);
      }
    });

    this._listEl.addEventListener('scroll', () => {
      if (this._isVisible) {
        this._renderVisibleRows();
      }
    });

    this.element.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.stopPropagation();
      },
      { passive: true }
    );

    // Details overlay events (keep editor textarea focused & prevent click-through)
    this._detailsEl.addEventListener('mousedown', (e: MouseEvent) => {
      e.stopPropagation();
      if (e.target === this._detailsCloseBtn || this._findClosestClass(e.target, 'mythic-suggest-details-close')) {
        e.preventDefault();
      }
    });

    this._detailsEl.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      if (e.target === this._detailsCloseBtn || this._findClosestClass(e.target, 'mythic-suggest-details-close')) {
        this.toggleDetails(false);
      }
    });

    this._detailsEl.addEventListener(
      'touchstart',
      (e: TouchEvent) => {
        e.stopPropagation();
      },
      { passive: true }
    );

    this._detailsEl.addEventListener(
      'touchend',
      (e: TouchEvent) => {
        e.stopPropagation();
        if (e.target === this._detailsCloseBtn || this._findClosestClass(e.target, 'mythic-suggest-details-close')) {
          e.preventDefault();
          this.toggleDetails(false);
        }
      }
    );

    this._detailsEl.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        e.stopPropagation();
      },
      { passive: true }
    );
  }

  private _startResizeDrag(startEvent: MouseEvent): void {
    if (typeof window === 'undefined') {
      return;
    }
    this._resizeCleanup?.();

    const startX = startEvent.clientX;
    const startY = startEvent.clientY;
    const startWidth = this._widgetWidth;
    const startHeight = this._widgetHeight;
    const rowHeight = this._getRowHeight();

    const onMouseMove = (moveEvent: MouseEvent) => {
      const viewport = this._host.getViewportBounds();
      const maxWidth = Math.max(MIN_WIDTH, viewport.width - this._widgetLeft - 8);
      const maxHeight = Math.max(rowHeight * 2, viewport.height - this._widgetTop - 8);

      const nextWidth = Math.max(MIN_WIDTH, Math.min(maxWidth, startWidth + (moveEvent.clientX - startX)));
      const nextHeight = Math.max(
        rowHeight + this._getStatusBarHeight() + 2,
        Math.min(maxHeight, startHeight + (moveEvent.clientY - startY))
      );

      this._userWidth = Math.round(nextWidth);
      this._userHeight = Math.round(nextHeight);
      this._revealIndex(this._focusedIndex);
      this._renderVisibleRows();
      this._updatePosition();
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', cleanup);
      this._resizeCleanup = null;
    };

    this._resizeCleanup = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', cleanup);
  }
}
