import { describe, it, expect, beforeEach } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { computeRanges } from '@mythic/core/language/IndentRangeProvider';
import { FoldingModel } from '@mythic/core/language/FoldingModel';
import { EditorView } from '@mythic/view/EditorView';
import { Selection } from '@mythic/core/model/Selection';

class MockClassList {
  private classes = new Set<string>();
  constructor(initial: string = '') {
    if (initial) initial.split(/\s+/).filter(Boolean).forEach(c => this.classes.add(c));
  }
  add(...tokens: string[]) { tokens.forEach(t => this.classes.add(t)); }
  remove(...tokens: string[]) { tokens.forEach(t => this.classes.delete(t)); }
  contains(token: string) { return this.classes.has(token); }
}

class MockNode {
  childNodes: MockNode[] = [];
  parentNode: MockNode | null = null;
  textContent: string = '';

  appendChild(child: MockNode): MockNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: MockNode): MockNode {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...newChildren: MockNode[]): void {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    for (const c of newChildren) {
      if ((c as any).isFragment) {
        for (const fc of c.childNodes) {
          fc.parentNode = this;
          this.childNodes.push(fc);
        }
        c.childNodes = [];
      } else {
        c.parentNode = this;
        this.childNodes.push(c);
      }
    }
  }

  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  setAttribute() {}
  removeAttribute() {}
  getAttribute() { return null; }
  focus() {}
  blur() {}
}

class MockElement extends MockNode {
  private _className: string = '';
  style: Record<string, string> = {};
  clientWidth = 800;
  clientHeight = 600;
  scrollTop = 0;
  scrollLeft = 0;
  readOnly = false;
  value = '';
  classList = new MockClassList();
  private listeners: Map<string, Array<(e: any) => void>> = new Map();

  get className(): string { return this._className; }
  set className(val: string) {
    this._className = val;
    this.classList = new MockClassList(val);
  }

  closest(selector: string): MockElement | null {
    const tokens = selector.split(',').map(s => s.trim()).filter(Boolean);
    let cur: MockNode | null = this;
    while (cur) {
      if (cur instanceof MockElement) {
        for (const tok of tokens) {
          if (tok.startsWith('.') && cur.classList.contains(tok.slice(1))) {
            return cur;
          }
        }
      }
      cur = cur.parentNode;
    }
    return null;
  }

  addEventListener(type: string, cb: (e: any) => void) {
    let list = this.listeners.get(type);
    if (!list) { list = []; this.listeners.set(type, list); }
    list.push(cb);
  }

  removeEventListener(type: string, cb: (e: any) => void) {
    const list = this.listeners.get(type);
    if (list) {
      const idx = list.indexOf(cb);
      if (idx !== -1) list.splice(idx, 1);
    }
  }

  dispatchEvent(event: any) {
    const list = this.listeners.get(event.type);
    if (list) {
      for (const cb of list) cb(event);
    }
    return true;
  }
}

class MockDocumentFragment extends MockNode {
  readonly isFragment = true;
}

beforeEach(() => {
  (globalThis as any).document = {
    createElement: () => new MockElement(),
    createTextNode: (text: string) => {
      const n = new MockNode();
      n.textContent = text;
      return n;
    },
    createDocumentFragment: () => new MockDocumentFragment(),
    body: new MockElement()
  };
  (globalThis as any).window = {
    addEventListener: () => {},
    removeEventListener: () => {}
  };
});

describe('Code Folding Subsystem (VS Code Port)', () => {
  it('computes indentation and marker folding ranges accurately', () => {
    const code = [
      'function outer() {',       // 1
      '  if (true) {',           // 2
      '    return 1;',           // 3
      '  }',                     // 4
      '  // #region custom',     // 5
      '  const a = 1;',          // 6
      '  // #endregion',         // 7
      '}'                        // 8
    ].join('\n');

    const buffer = new PieceTreeTextBuffer(code, '\n');
    const regions = computeRanges(buffer, 2, false, {
      start: /^\s*\/\/\s*#?region\b/,
      end: /^\s*\/\/\s*#?endregion\b/
    });

    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < regions.length; i++) {
      pairs.push([regions.getStartLineNumber(i), regions.getEndLineNumber(i)]);
    }

    expect(pairs).toContainEqual([1, 7]);
    expect(pairs).toContainEqual([2, 3]);
    expect(pairs).toContainEqual([5, 7]);
  });

  it('handles Python offSide folding rules including blank lines', () => {
    const pyCode = [
      'def foo():',       // 1
      '    x = 1',        // 2
      '',                 // 3 (blank line before next top-level block)
      'def bar():',       // 4
      '    return 2'      // 5
    ].join('\n');

    const buffer = new PieceTreeTextBuffer(pyCode, '\n');
    const regions = computeRanges(buffer, 4, true);

    expect(regions.length).toBe(2);
    expect([regions.getStartLineNumber(0), regions.getEndLineNumber(0)]).toEqual([1, 2]);
    expect([regions.getStartLineNumber(1), regions.getEndLineNumber(1)]).toEqual([4, 5]);
  });

  it('FoldingModel tracks collapse state, hidden lines, and expandLines', () => {
    const code = 'function a() {\n  const x = 1;\n  const y = 2;\n}\nconst z = 3;';
    const buffer = new PieceTreeTextBuffer(code, '\n');
    const model = new FoldingModel();
    model.update(computeRanges(buffer, 2, false), buffer.getLineCount());

    expect(model.getFoldState(1)).toBe('expanded');
    expect(model.toggleAtLine(1)).toBe(true);
    expect(model.getFoldState(1)).toBe('collapsed');
    expect(model.isHeaderCollapsed(1)).toBe(true);
    expect(model.isLineHidden(1)).toBe(false);
    expect(model.isLineHidden(2)).toBe(true);
    expect(model.isLineHidden(3)).toBe(true);
    expect(model.isLineHidden(4)).toBe(false);

    expect(model.expandLines([3])).toBe(true);
    expect(model.isLineHidden(2)).toBe(false);
    expect(model.isHeaderCollapsed(1)).toBe(false);
  });

  it('EditorView collapses lines in PrefixSumComputer, renders gutter chevrons & inline ... pill', () => {
    const mount = new MockElement();
    const code = [
      'function demo() {',   // 1
      '  const a = 1;',      // 2
      '  const b = 2;',      // 3
      '  return a + b;',     // 4
      '}',                   // 5
      'const tail = 99;'     // 6
    ].join('\n');

    const buffer = new PieceTreeTextBuffer(code, '\n');
    const view = new EditorView(mount as any, buffer, { languageId: 'javascript' });

    expect(view.getTotalViewLines()).toBe(6);

    // Gutter shows expanded chevron on line 1
    const gutter = (view as any).gutter;
    const foldBtn = gutter.getFoldControlElement(1) as MockElement;
    expect(foldBtn).toBeDefined();
    expect(foldBtn.classList.contains('expanded')).toBe(true);
    expect(foldBtn.textContent).toBe('⌄');

    // Click fold button on line 1 -> collapses lines 2..4
    gutter.container.dispatchEvent({ type: 'click', target: foldBtn, stopPropagation: () => {} });

    expect(view.isLineFolded(1)).toBe(true);
    expect(view.isLineHidden(2)).toBe(true);
    expect(view.isLineHidden(4)).toBe(true);
    expect(view.isLineHidden(5)).toBe(false);
    expect(view.getTotalViewLines()).toBe(3); // lines 1, 5, 6

    // View line 2 now maps to model line 5 ('}')
    expect(view.getViewLineContent(2)).toBe('}');
    expect(view.getViewLineContent(3)).toBe('const tail = 99;');

    // Inline '...' badge rendered on line 1
    const line1El = (view as any).linesCollection.getLineElement(1) as MockElement;
    const hasInlineFoldedPill = line1El.childNodes.some(
      n => n instanceof MockElement && n.classList.contains('mythic-inline-folded') && n.textContent === '...'
    );
    expect(hasInlineFoldedPill).toBe(true);

    // Arrow down from line 1 skips lines 2..4 and lands on model line 5
    view.setSelection(new Selection(1, 1, 1, 1));
    view.handleKey('DOWN');
    expect(view.getPosition().lineNumber).toBe(5);

    // Unfold restores all 6 lines and removes '...' pill
    expect(view.unfoldAt(1)).toBe(true);
    expect(view.getTotalViewLines()).toBe(6);
    expect(view.isLineHidden(2)).toBe(false);
  });

  it('EditorView works cleanly with both wordWrap="on" and revealLine unfolding', () => {
    const mount = new MockElement();
    const code = [
      'function wrapDemo() {',
      '  const longLine = "this line is folded inside wrapDemo and has plenty of text";',
      '}',
      'const end = 1;'
    ].join('\n');

    const buffer = new PieceTreeTextBuffer(code, '\n');
    const view = new EditorView(mount as any, buffer, {
      languageId: 'javascript',
      wordWrap: 'on'
    });

    const beforeViewLines = view.getTotalViewLines();
    expect(view.foldAt(1)).toBe(true);
    expect(view.getTotalViewLines()).toBeLessThan(beforeViewLines);
    expect(view.isLineHidden(2)).toBe(true);

    // Cursor inside folded range snaps to header line
    expect(view.getPosition().lineNumber).toBe(1);

    // Revealing hidden line 2 unfolds automatically
    view.revealLine(2, 3, true);
    expect(view.isLineHidden(2)).toBe(false);
    expect(view.getTotalViewLines()).toBe(beforeViewLines);
    expect(view.getPosition().lineNumber).toBe(2);

    // Toggling folding via updateOptions({ folding: false / true })
    expect(view.foldAt(1)).toBe(true);
    expect(view.isLineHidden(2)).toBe(true);
    view.updateOptions({ folding: false });
    expect(view.isLineHidden(2)).toBe(false);
    expect(view.getTotalViewLines()).toBe(beforeViewLines);
    expect((view as any).gutter.getFoldControlElement(1)).toBeUndefined();
    view.updateOptions({ folding: true });
    expect((view as any).gutter.getFoldControlElement(1)).toBeDefined();
  });
});
