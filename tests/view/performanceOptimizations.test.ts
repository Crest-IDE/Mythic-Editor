import { describe, it, expect, beforeEach } from 'vitest';
import { EditorView } from '@mythic/view/EditorView';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { Selection } from '@mythic/core/model/Selection';
import { PrefixSumComputer } from '@mythic/core/model/PrefixSumComputer';
import { RenderedLinesCollection, ILineTokensProvider } from '@mythic/view/RenderedLinesCollection';
import { Viewport } from '@mythic/view/Viewport';
import { BracketMatching } from '@mythic/core/language/BracketMatching';

let createElementCount = 0;

class MockClassList {
  private classes = new Set<string>();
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

  getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 240 }; }
  setAttribute() {}
  removeAttribute() {}
  getAttribute() { return null; }
  closest() { return null; }
  addEventListener() {}
  removeEventListener() {}
  focus() {}
  blur() {}
}

class MockElement extends MockNode {
  className: string = '';
  style: Record<string, string> = {};
  clientWidth = 320;
  clientHeight = 240;
  scrollTop = 0;
  scrollLeft = 0;
  readOnly = false;
  value = '';
  classList = new MockClassList();
}

class MockDocumentFragment extends MockNode {
  readonly isFragment = true;
}

beforeEach(() => {
  createElementCount = 0;
  (globalThis as any).document = {
    createElement: (_tag: string) => {
      createElementCount++;
      return new MockElement();
    },
    createTextNode: (text: string) => {
      const node = new MockNode();
      node.textContent = text;
      return node;
    },
    createDocumentFragment: () => new MockDocumentFragment(),
    body: new MockElement()
  };
  (globalThis as any).window = {
    addEventListener: () => {},
    removeEventListener: () => {}
  };
});

describe('Performance Optimizations Correctness', () => {
  it('PrefixSumComputer supports incremental setValue, insertValues, and removeValues', () => {
    const psc = new PrefixSumComputer(new Uint32Array([1, 2, 1, 3]));
    expect(psc.getTotalSum()).toBe(7);
    expect(psc.getLocationAtViewLine(3)).toEqual({
      modelLineNumber: 2,
      outputLineIndex: 1,
      isFirstViewLine: false
    });

    // No-op setValue returns false
    expect(psc.setValue(1, 2)).toBe(false);
    // Actual change updates sums lazily
    expect(psc.setValue(1, 4)).toBe(true);
    expect(psc.getTotalSum()).toBe(9);
    expect(psc.getViewLineNumber(3, 0)).toBe(6);

    // Insert 2 lines at index 2
    expect(psc.insertValues(2, [2, 2])).toBe(true);
    expect(psc.getCount()).toBe(6);
    expect(psc.getTotalSum()).toBe(13);
    expect(psc.getViewLineNumber(5, 0)).toBe(10);

    // Remove 2 lines at index 2
    expect(psc.removeValues(2, 2)).toBe(true);
    expect(psc.getCount()).toBe(4);
    expect(psc.getTotalSum()).toBe(9);
    expect(psc.getViewLineNumber(3, 0)).toBe(6);
  });

  it('EditorView maintains accurate wrap counts across typing, multiline paste, backspace across EOL, and undo/redo', () => {
    const mount = new MockElement();
    const initial = 'short\nsecond line with enough words to wrap across multiple view lines cleanly\nend';
    const buf = new PieceTreeTextBuffer(initial, '\n');
    const view = new EditorView(mount as any, buf, { wordWrap: 'on' });

    const initialViewLines = view.getTotalViewLines();
    expect(initialViewLines).toBeGreaterThan(3);

    // Multiline paste on line 1
    view.setSelection(new Selection(1, 6, 1, 6));
    view.typeText('\npasted line A\npasted line B');
    expect(buf.getLineCount()).toBe(5);
    expect(view.getTotalViewLines()).toBe(initialViewLines + 2);

    // Backspace across EOL at start of line 2
    view.setSelection(new Selection(2, 1, 2, 1));
    view.handleDeleteBackward();
    expect(buf.getLineCount()).toBe(4);
    expect(buf.getLineContent(1)).toBe('shortpasted line A');

    // Undo reverts compressed edit stack back cleanly without full-buffer getText()
    expect(view.undo()).toBe(true);
    expect(buf.getLineCount()).toBe(3);
    expect(buf.getLineContent(1)).toBe('short');

    // Redo restores the state cleanly as well
    expect(view.redo()).toBe(true);
    expect(buf.getLineCount()).toBe(4);
    expect(buf.getLineContent(1)).toBe('shortpasted line A');
  });

  it('RenderedLinesCollection pools line and span DOM nodes across scroll frames', () => {
    const container = new MockElement();
    const viewport = new Viewport(20, 8);
    const provider: ILineTokensProvider = {
      getLineTokens: () => [
        { startIndex: 0, endIndex: 5, type: 'keyword' },
        { startIndex: 6, endIndex: 9, type: 'variable' }
      ]
    };
    const collection = new RenderedLinesCollection(container as any, viewport, provider);
    const lines = Array.from({ length: 100 }, (_, i) => `const v_${i} = ${i};`).join('\n');
    const buf = new PieceTreeTextBuffer(lines, '\n');

    // Initial render creates nodes for lines 1..10
    collection.update(1, 10, buf);
    expect(container.childNodes.length).toBe(10);
    const afterInitialCreates = createElementCount;
    expect(afterInitialCreates).toBeGreaterThan(0);

    // Scroll far down (completely disjoint window 50..59) -> reuses pooled line divs and token spans!
    createElementCount = 0;
    collection.update(50, 59, buf);
    expect(container.childNodes.length).toBe(10);
    expect(createElementCount).toBe(0);
  });

  it('BracketMatching.getInvalidBrackets fast-path handles nested, ignored, and invalid brackets identically', () => {
    const buf = new PieceTreeTextBuffer(
      'function f() {\n  const s = "{([";\n  return [1, 2]);\n',
      '\n'
    );
    const provider = {
      getLineTokens: (line: number) =>
        line === 2 ? [{ startIndex: 12, endIndex: 17, type: 'string' }] : undefined
    };
    const invalid = BracketMatching.getInvalidBrackets(buf, undefined, provider);
    expect(invalid.map(b => ({ char: b.char, type: b.type, line: b.range.startLineNumber }))).toEqual([
      { char: '{', type: 'unclosed-opening-bracket', line: 1 },
      { char: ')', type: 'unexpected-closing-bracket', line: 3 }
    ]);
  });
});
