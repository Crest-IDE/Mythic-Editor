import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Position } from '../../src/core/model/Position';
import { CompletionModel, LineContext } from '../../src/core/suggest/CompletionModel';
import {
  CompletionItemKind,
  CompletionItemTag,
  ICompletionProvider,
  ResolvedCompletionItem
} from '../../src/core/suggest/CompletionTypes';
import { ViewSuggestWidget } from '../../src/view/ViewSuggestWidget';

class MockClassList {
  private readonly classes = new Set<string>();
  constructor(initial = '') {
    initial
      .split(/\s+/)
      .filter(Boolean)
      .forEach(c => this.classes.add(c));
  }
  add(...tokens: string[]): void {
    tokens.forEach(t => this.classes.add(t));
  }
  remove(...tokens: string[]): void {
    tokens.forEach(t => this.classes.delete(t));
  }
  contains(token: string): boolean {
    return this.classes.has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.classes.add(token);
      return true;
    }
    if (force === false) {
      this.classes.delete(token);
      return false;
    }
    if (this.classes.has(token)) {
      this.classes.delete(token);
      return false;
    }
    this.classes.add(token);
    return true;
  }
}

class MockElement {
  childNodes: MockElement[] = [];
  parentNode: MockElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  classList = new MockClassList();
  id = '';
  type = '';
  scrollTop = 0;
  offsetWidth = 240;
  clientWidth = 375;
  clientHeight = 667;
  private _className = '';
  private _textContent = '';
  private readonly listeners: Record<string, Array<(e: any) => void>> = {};

  get firstChild(): MockElement | null {
    return this.childNodes[0] ?? null;
  }

  get parentElement(): MockElement | null {
    return this.parentNode;
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
    this.classList = new MockClassList(val);
  }

  get textContent(): string {
    if (this.childNodes.length === 0) {
      return this._textContent;
    }
    return this.childNodes.map(c => c.textContent).join('');
  }

  set textContent(val: string) {
    this.childNodes = [];
    this._textContent = val;
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  addEventListener(type: string, cb: (e: any) => void): void {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }
    this.listeners[type].push(cb);
  }

  dispatchEvent(event: any): void {
    const list = this.listeners[event.type];
    if (list) {
      for (const cb of list) {
        cb(event);
      }
    }
  }
}

function findAllByClass(root: MockElement, className: string): MockElement[] {
  const out: MockElement[] = [];
  if (root.classList.contains(className)) {
    out.push(root);
  }
  for (const child of root.childNodes) {
    out.push(...findAllByClass(child, className));
  }
  return out;
}

const dummyProvider: ICompletionProvider = { provideCompletionItems: () => [] };

function makeScoredItems(labels: string[], typed: string): ResolvedCompletionItem[] {
  const pos = new Position(1, typed.length + 1);
  const items = labels.map(label => {
    const completion = {
      label,
      kind: CompletionItemKind.Function,
      detail: `${label}()`,
      documentation: `Docs for ${label}`,
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: pos.column }
    };
    return new ResolvedCompletionItem(pos, completion, { suggestions: [completion] }, dummyProvider);
  });
  return new CompletionModel(items, pos.column, new LineContext(typed, 0)).items;
}

describe('ViewSuggestWidget', () => {
  let root: MockElement;

  beforeEach(() => {
    (globalThis as any).document = {
      createElement: () => new MockElement(),
      createTextNode: (text: string) => {
        const node = new MockElement();
        node.textContent = text;
        return node;
      }
    };
    root = new MockElement();
  });

  afterEach(() => {
    delete (globalThis as any).document;
  });

  it('positions below cursor when bottom space is sufficient and renders match highlights', () => {
    const widget = new ViewSuggestWidget(root as unknown as HTMLElement, {
      getScrolledVisiblePosition: () => ({ top: 40, left: 60, height: 20 }),
      getViewportBounds: () => ({ width: 800, height: 600 })
    });

    const items = makeScoredItems(['console', 'concat', 'construct'], 'con');
    widget.show(items, 0, new Position(1, 4));

    expect(widget.isVisible).toBe(true);
    expect(widget.placement).toBe('below');
    expect(widget.element.style.transform).toBe('translate3d(60px, 62px, 0)');

    const highlights = findAllByClass(widget.element as unknown as MockElement, 'mythic-suggest-highlight');
    expect(highlights.length).toBeGreaterThanOrEqual(3);
    expect(highlights[0].textContent.toLowerCase()).toBe('con');
  });

  it('flips above cursor when bottom space is tight and clamps width on mobile viewports', () => {
    const widget = new ViewSuggestWidget(root as unknown as HTMLElement, {
      getScrolledVisiblePosition: () => ({ top: 320, left: 310, height: 20 }),
      getViewportBounds: () => ({ width: 375, height: 380 })
    });

    const items = makeScoredItems(['alpha', 'apply', 'assign', 'await'], 'a');
    widget.show(items, 0, new Position(10, 20));

    expect(widget.placement).toBe('above');
    expect(widget.element.classList.contains('above')).toBe(true);
    expect(widget.element.style.maxWidth).toBe('359px');
    // Left clamped so 240px widget does not overflow 375px viewport
    expect(widget.element.style.transform).toContain('translate3d(127px,');
  });

  it('supports keyboard navigation and details toggle', () => {
    const widget = new ViewSuggestWidget(root as unknown as HTMLElement, {
      getScrolledVisiblePosition: () => ({ top: 20, left: 20, height: 20 }),
      getViewportBounds: () => ({ width: 800, height: 600 })
    });

    const items = makeScoredItems(['a1', 'a2', 'a3', 'a4'], 'a');
    widget.show(items, 0, new Position(1, 2));
    expect(widget.focusedIndex).toBe(0);

    widget.selectNext();
    expect(widget.focusedIndex).toBe(1);
    widget.selectPrev();
    expect(widget.focusedIndex).toBe(0);
    widget.selectPrev();
    expect(widget.focusedIndex).toBe(3);

    widget.toggleDetails(true);
    expect(widget.detailsVisible).toBe(true);
  });

  it('distinguishes touch tap vs scroll and prevents mousedown blur', () => {
    const widget = new ViewSuggestWidget(root as unknown as HTMLElement, {
      getScrolledVisiblePosition: () => ({ top: 20, left: 20, height: 20 }),
      getViewportBounds: () => ({ width: 375, height: 667 })
    });

    const selected: number[] = [];
    widget.onDidSelect(idx => selected.push(idx));

    const items = makeScoredItems(['alpha', 'apricot'], 'a');
    widget.show(items, 0, new Position(1, 2));

    const rows = findAllByClass(widget.element as unknown as MockElement, 'mythic-suggest-row');
    expect(rows.length).toBe(2);

    let mousedownPrevented = false;
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'mousedown',
      preventDefault: () => {
        mousedownPrevented = true;
      },
      stopPropagation: () => {}
    });
    expect(mousedownPrevented).toBe(true);

    // Touch move > 8px -> scroll, must NOT accept
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'touchstart',
      touches: [{ clientX: 50, clientY: 100 }],
      stopPropagation: () => {}
    });
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'touchmove',
      touches: [{ clientX: 50, clientY: 120 }],
      stopPropagation: () => {}
    });
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'touchend',
      target: rows[1],
      preventDefault: () => {},
      stopPropagation: () => {}
    });
    expect(selected).toEqual([]);

    // Touch tap <= 8px -> selects row 1 and prevents default
    let tapPrevented = false;
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'touchstart',
      target: rows[1],
      touches: [{ clientX: 50, clientY: 100 }],
      stopPropagation: () => {}
    });
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'touchmove',
      touches: [{ clientX: 52, clientY: 103 }],
      stopPropagation: () => {}
    });
    (widget.element as unknown as MockElement).dispatchEvent({
      type: 'touchend',
      target: rows[1],
      preventDefault: () => {
        tapPrevented = true;
      },
      stopPropagation: () => {}
    });
    expect(tapPrevented).toBe(true);
    expect(selected).toEqual([1]);
  });

  it('renders VS Code symbol icons, color swatches, structured labels, and deprecated tags', () => {
    const widget = new ViewSuggestWidget(root as unknown as HTMLElement, {
      getScrolledVisiblePosition: () => ({ top: 20, left: 20, height: 20 }),
      getViewportBounds: () => ({ width: 1000, height: 700 }),
      getFontInfo: () => ({ fontFamily: 'JetBrains Mono', fontSize: 13, lineHeight: 21 })
    });

    const pos = new Position(1, 2);
    const items = [
      new ResolvedCompletionItem(
        pos,
        {
          label: { label: 'fetchData', detail: '(url: string)', description: 'api/client' },
          kind: CompletionItemKind.Method,
          tags: [CompletionItemTag.Deprecated]
        },
        { suggestions: [] },
        dummyProvider
      ),
      new ResolvedCompletionItem(
        pos,
        {
          label: '#38bdf8',
          kind: CompletionItemKind.Color
        },
        { suggestions: [] },
        dummyProvider
      )
    ];

    widget.show(items, 0, pos);

    const rows = findAllByClass(widget.element as unknown as MockElement, 'mythic-suggest-row');
    expect(rows.length).toBe(2);
    expect(rows[0].classList.contains('deprecated')).toBe(true);
    expect(rows[0].classList.contains('string-label')).toBe(false);
    expect(findAllByClass(rows[0], 'codicon-symbol-method').length).toBe(1);
    expect(findAllByClass(rows[0], 'mythic-suggest-signature')[0].textContent).toBe('(url: string)');
    expect(findAllByClass(rows[0], 'mythic-suggest-qualifier')[0].textContent).toBe('api/client');

    const swatches = findAllByClass(rows[1], 'mythic-suggest-colorspan');
    expect(swatches.length).toBe(1);
    expect(swatches[0].style.backgroundColor).toBe('#38bdf8');
  });

  it('docks floating details overlay on the side with Markdown rendering and supports message states', () => {
    const widget = new ViewSuggestWidget(root as unknown as HTMLElement, {
      getScrolledVisiblePosition: () => ({ top: 40, left: 60, height: 20 }),
      getViewportBounds: () => ({ width: 1200, height: 800 })
    });

    const pos = new Position(1, 4);
    const items = [
      new ResolvedCompletionItem(
        pos,
        {
          label: 'console',
          kind: CompletionItemKind.Variable,
          detail: 'var console: Console',
          documentation: {
            value: 'Logs output.\n\n```ts\nconsole.log("hi");\n```\n\nUse `warn` for warnings.'
          }
        },
        { suggestions: [] },
        dummyProvider
      )
    ];

    widget.show(items, 0, pos);
    widget.toggleDetails(true);

    expect(widget.detailsVisible).toBe(true);
    expect(widget.element.classList.contains('shows-details')).toBe(true);
    expect(widget.element.classList.contains('docs-side')).toBe(true);

    const detailsOverlay = findAllByClass(root, 'mythic-suggest-details')[0];
    expect(detailsOverlay.style.display).toBe('flex');
    expect(findAllByClass(detailsOverlay, 'mythic-suggest-md-codeblock').length).toBe(1);

    const closeBtn = findAllByClass(detailsOverlay, 'mythic-suggest-details-close')[0];
    detailsOverlay.dispatchEvent({
      type: 'click',
      target: closeBtn,
      stopPropagation: () => {}
    });
    expect(widget.detailsVisible).toBe(false);
    expect(detailsOverlay.style.display).toBe('none');

    widget.showLoading(pos);
    expect(widget.element.classList.contains('message')).toBe(true);
    expect(findAllByClass(widget.element as unknown as MockElement, 'mythic-suggest-message')[0].textContent).toBe(
      'Loading...'
    );

    widget.showEmpty(pos);
    expect(findAllByClass(widget.element as unknown as MockElement, 'mythic-suggest-message')[0].textContent).toBe(
      'No suggestions.'
    );

    widget.dispose();
    expect(root.childNodes.length).toBe(0);
  });
});
