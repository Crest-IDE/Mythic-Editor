/**
 * Mythic Editor - View Suggest Widget (Mobile-First Popup UI)
 *
 * Grounded in VS Code:
 * - vs/editor/contrib/suggest/browser/suggestWidget.ts
 * - vs/editor/contrib/suggest/browser/suggestWidgetRenderer.ts
 * - vs/editor/contrib/suggest/browser/suggestWidgetDetails.ts
 */

import { Position } from '../core/model/Position';
import { IDisposable, SimpleEmitter } from '../core/suggest/CancellationToken';
import { CompletionItemKind, ResolvedCompletionItem } from '../core/suggest/CompletionTypes';
import { getMatchRanges } from '../core/suggest/FuzzyScorer';

export interface ISuggestWidgetHost {
  getScrolledVisiblePosition(pos: Position): { top: number; left: number; height: number } | null;
  getViewportBounds(): { width: number; height: number };
}

const ROW_HEIGHT = 28;
const MAX_VISIBLE_ROWS_DESKTOP = 8;
const MAX_VISIBLE_ROWS_COMPACT = 5;
const TOUCH_SCROLL_THRESHOLD_PX = 8;

const KIND_BADGES: Record<number, { text: string; cls: string }> = {
  [CompletionItemKind.Text]: { text: 'txt', cls: 'text' },
  [CompletionItemKind.Method]: { text: 'mth', cls: 'method' },
  [CompletionItemKind.Function]: { text: 'fn', cls: 'function' },
  [CompletionItemKind.Constructor]: { text: 'ctor', cls: 'constructor' },
  [CompletionItemKind.Field]: { text: 'fld', cls: 'field' },
  [CompletionItemKind.Variable]: { text: 'var', cls: 'variable' },
  [CompletionItemKind.Class]: { text: 'cls', cls: 'class' },
  [CompletionItemKind.Interface]: { text: 'ifc', cls: 'interface' },
  [CompletionItemKind.Module]: { text: 'mod', cls: 'module' },
  [CompletionItemKind.Property]: { text: 'prp', cls: 'property' },
  [CompletionItemKind.Unit]: { text: 'unt', cls: 'unit' },
  [CompletionItemKind.Value]: { text: 'val', cls: 'value' },
  [CompletionItemKind.Enum]: { text: 'enm', cls: 'enum' },
  [CompletionItemKind.Keyword]: { text: 'kw', cls: 'keyword' },
  [CompletionItemKind.Snippet]: { text: 'snp', cls: 'snippet' },
  [CompletionItemKind.Color]: { text: 'clr', cls: 'color' },
  [CompletionItemKind.File]: { text: 'fil', cls: 'file' },
  [CompletionItemKind.Reference]: { text: 'ref', cls: 'reference' },
  [CompletionItemKind.Folder]: { text: 'dir', cls: 'folder' },
  [CompletionItemKind.Constant]: { text: 'cst', cls: 'constant' },
  [CompletionItemKind.Struct]: { text: 'str', cls: 'struct' },
  [CompletionItemKind.Event]: { text: 'evt', cls: 'event' },
  [CompletionItemKind.Operator]: { text: 'opr', cls: 'operator' },
  [CompletionItemKind.TypeParameter]: { text: 'typ', cls: 'type' }
};

export class ViewSuggestWidget implements IDisposable {
  readonly element: HTMLElement;
  private readonly _listEl: HTMLElement;
  private readonly _spacerEl: HTMLElement;
  private readonly _rowsEl: HTMLElement;
  private readonly _detailsEl: HTMLElement;
  private readonly _detailsTitleEl: HTMLElement;
  private readonly _detailsBodyEl: HTMLElement;
  private readonly _infoBtnEl: HTMLButtonElement;

  private readonly _onDidSelect = new SimpleEmitter<number>();
  private readonly _onDidFocus = new SimpleEmitter<number>();
  private readonly _onDidToggleDetails = new SimpleEmitter<boolean>();

  readonly onDidSelect = this._onDidSelect.event;
  readonly onDidFocus = this._onDidFocus.event;
  readonly onDidToggleDetails = this._onDidToggleDetails.event;

  private _items: ResolvedCompletionItem[] = [];
  private _focusedIndex = 0;
  private _isVisible = false;
  private _showDetails = false;
  private _anchorPos: Position | null = null;
  private _lockedPlacement: 'below' | 'above' | null = null;

  private _touchStartX = 0;
  private _touchStartY = 0;
  private _touchMoved = false;
  private _touchedIndex = -1;

  constructor(
    private readonly _rootElement: HTMLElement,
    private readonly _host: ISuggestWidgetHost
  ) {
    this.element = document.createElement('div');
    this.element.className = 'mythic-suggest-widget';
    this.element.setAttribute('role', 'listbox');
    this.element.setAttribute('aria-label', 'Suggestions');
    this.element.style.display = 'none';

    const headerBar = document.createElement('div');
    headerBar.className = 'mythic-suggest-main';

    this._listEl = document.createElement('div');
    this._listEl.className = 'mythic-suggest-list';

    this._spacerEl = document.createElement('div');
    this._spacerEl.className = 'mythic-suggest-scroll-spacer';

    this._rowsEl = document.createElement('div');
    this._rowsEl.className = 'mythic-suggest-rows';

    this._listEl.appendChild(this._spacerEl);
    this._spacerEl.appendChild(this._rowsEl);

    this._infoBtnEl = document.createElement('button');
    this._infoBtnEl.type = 'button';
    this._infoBtnEl.className = 'mythic-suggest-info-btn';
    this._infoBtnEl.textContent = '?';
    this._infoBtnEl.setAttribute('aria-label', 'Toggle suggestion details');

    headerBar.appendChild(this._listEl);
    headerBar.appendChild(this._infoBtnEl);
    this.element.appendChild(headerBar);

    this._detailsEl = document.createElement('div');
    this._detailsEl.className = 'mythic-suggest-details';
    this._detailsEl.style.display = 'none';

    this._detailsTitleEl = document.createElement('div');
    this._detailsTitleEl.className = 'mythic-suggest-details-title';
    this._detailsBodyEl = document.createElement('div');
    this._detailsBodyEl.className = 'mythic-suggest-details-body';

    this._detailsEl.appendChild(this._detailsTitleEl);
    this._detailsEl.appendChild(this._detailsBodyEl);
    this.element.appendChild(this._detailsEl);

    this._rootElement.appendChild(this.element);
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

  show(items: ResolvedCompletionItem[], activeIndex: number, anchorPos: Position): void {
    const wasVisible = this._isVisible;
    if (!wasVisible) {
      this._lockedPlacement = null;
      this._listEl.scrollTop = 0;
    }
    this._isVisible = true;
    this.element.style.display = 'flex';
    this.element.classList.add('visible');
    this.updateItems(items, activeIndex, anchorPos);
  }

  updateItems(items: ResolvedCompletionItem[], activeIndex: number, anchorPos: Position): void {
    this._items = items;
    this._anchorPos = anchorPos.clone();

    if (items.length === 0) {
      this.hide();
      return;
    }

    const clampedIndex = Math.max(0, Math.min(activeIndex, items.length - 1));
    this._focusedIndex = clampedIndex;

    this._spacerEl.style.height = `${items.length * ROW_HEIGHT}px`;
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
    this._items = [];
    this._focusedIndex = 0;
    this._anchorPos = null;
    this._lockedPlacement = null;
    this.element.style.display = 'none';
    this.element.classList.remove('visible');
    this.element.removeAttribute('aria-activedescendant');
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
    this._infoBtnEl.classList.toggle('active', this._showDetails);
    this.updateFocusedDetails(this._items[this._focusedIndex]);
    this._updatePosition();
    this._onDidToggleDetails.fire(this._showDetails);
  }

  updateFocusedDetails(item: ResolvedCompletionItem | undefined): void {
    const hasContent = Boolean(item && (item.completion.detail || item.completion.documentation));
    if (!this._showDetails || !hasContent || !item) {
      this._detailsEl.style.display = 'none';
      return;
    }
    this._detailsTitleEl.textContent = item.completion.detail ?? item.textLabel;
    this._detailsBodyEl.textContent = item.completion.documentation ?? '';
    this._detailsBodyEl.style.display = item.completion.documentation ? 'block' : 'none';
    this._detailsEl.style.display = 'block';
  }

  reposition(): void {
    if (this._isVisible && this._anchorPos) {
      this._updatePosition();
    }
  }

  dispose(): void {
    this.hide();
    this._onDidSelect.dispose();
    this._onDidFocus.dispose();
    this._onDidToggleDetails.dispose();
    if (this.element.parentNode) {
      this.element.parentNode.removeChild(this.element);
    }
  }

  private _getMaxVisibleRows(): number {
    const viewport = this._host.getViewportBounds();
    return viewport.height < 420 || viewport.width < 600
      ? MAX_VISIBLE_ROWS_COMPACT
      : MAX_VISIBLE_ROWS_DESKTOP;
  }

  private _revealIndex(index: number): void {
    const maxRows = this._getMaxVisibleRows();
    const listHeight = Math.min(this._items.length, maxRows) * ROW_HEIGHT;
    this._listEl.style.maxHeight = `${listHeight}px`;

    const itemTop = index * ROW_HEIGHT;
    const itemBottom = itemTop + ROW_HEIGHT;
    const scrollTop = this._listEl.scrollTop || 0;

    if (itemTop < scrollTop) {
      this._listEl.scrollTop = itemTop;
    } else if (itemBottom > scrollTop + listHeight) {
      this._listEl.scrollTop = Math.max(0, itemBottom - listHeight);
    }
  }

  private _renderVisibleRows(): void {
    const maxRows = this._getMaxVisibleRows();
    const visibleCount = Math.min(this._items.length, maxRows);
    const listHeight = visibleCount * ROW_HEIGHT;
    const scrollTop = this._listEl.scrollTop || 0;

    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 1);
    const endIdx = Math.min(
      this._items.length,
      Math.ceil((scrollTop + listHeight) / ROW_HEIGHT) + 2
    );

    this._rowsEl.style.transform = `translate3d(0, ${startIdx * ROW_HEIGHT}px, 0)`;
    this._clearRows();

    for (let i = startIdx; i < endIdx; i++) {
      const item = this._items[i];
      const row = this._createRowElement(item, i, i === this._focusedIndex);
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
    isFocused: boolean
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = isFocused ? 'mythic-suggest-row focused' : 'mythic-suggest-row';
    row.id = `mythic-suggest-row-${index}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', isFocused ? 'true' : 'false');
    row.dataset.index = String(index);
    row.style.height = `${ROW_HEIGHT}px`;

    const kindInfo = KIND_BADGES[item.completion.kind ?? CompletionItemKind.Text] ?? {
      text: 'txt',
      cls: 'text'
    };
    const kindEl = document.createElement('span');
    kindEl.className = `mythic-suggest-kind mythic-suggest-kind-${kindInfo.cls}`;
    kindEl.textContent = kindInfo.text;
    row.appendChild(kindEl);

    const labelEl = document.createElement('span');
    labelEl.className = 'mythic-suggest-label';
    this._appendHighlightedLabel(labelEl, item.textLabel, getMatchRanges(item.score));
    row.appendChild(labelEl);

    if (item.completion.detail) {
      const detailEl = document.createElement('span');
      detailEl.className = 'mythic-suggest-detail';
      detailEl.textContent = item.completion.detail;
      row.appendChild(detailEl);
    }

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

  private _updatePosition(): void {
    if (!this._anchorPos) {
      return;
    }
    const anchor = this._host.getScrolledVisiblePosition(this._anchorPos);
    if (!anchor) {
      return;
    }

    const viewport = this._host.getViewportBounds();
    const maxWidth = Math.min(360, Math.max(180, viewport.width - 16));
    this.element.style.maxWidth = `${maxWidth}px`;
    const widgetWidth = Math.min(maxWidth, Math.max(220, this.element.offsetWidth || maxWidth));

    const maxRows = this._getMaxVisibleRows();
    const listHeight = Math.min(this._items.length, maxRows) * ROW_HEIGHT;
    const detailsHeight = this._showDetails && this._detailsEl.style.display !== 'none' ? 84 : 0;
    const widgetHeight = listHeight + detailsHeight + 8;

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

    this.element.classList.toggle('above', this._lockedPlacement === 'above');
    this.element.classList.toggle('below', this._lockedPlacement === 'below');
    this.element.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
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

  private _bindEvents(): void {
    // Prevent blurring InputController.textArea (which would dismiss Android soft keyboard)
    this.element.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    });

    this.element.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation();
      if (e.target === this._infoBtnEl) {
        this.toggleDetails();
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
      if (e.target === this._infoBtnEl) {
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
  }
}
