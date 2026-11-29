import { describe, it, expect, beforeEach } from 'vitest';
import { EditorView } from '@mythic/view/EditorView';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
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
  closest() { return null; }
  addEventListener() {}
  removeEventListener() {}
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

  get className(): string { return this._className; }
  set className(val: string) {
    this._className = val;
    this.classList = new MockClassList(val);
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

describe('EditorView editor.lineNumbers (VS Code Port)', () => {
  it('supports "on", "off", "relative", and "interval" modes dynamically', () => {
    const mount = new MockElement();
    const lines = Array.from({ length: 15 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join('\n');
    const buffer = new PieceTreeTextBuffer(lines, '\n');

    const view = new EditorView(mount as any, buffer, { lineNumbers: 'on' });
    const gutter = (view as any).gutter;

    // 1. Default 'on'
    expect(view.getLineNumbers()).toBe('on');
    expect(gutter.getLineNumberElement(1)?.textContent).toBe('1');
    expect(gutter.getLineNumberElement(5)?.textContent).toBe('5');

    // 2. 'relative' around cursor on line 5
    view.setSelection(new Selection(5, 1, 5, 1));
    view.setLineNumbers('relative');
    expect(gutter.getLineNumberElement(5)?.textContent).toBe('5');
    expect(gutter.getLineNumberElement(5)?.classList.contains('relative-current-line-number')).toBe(true);
    expect(gutter.getLineNumberElement(4)?.textContent).toBe('1');
    expect(gutter.getLineNumberElement(1)?.textContent).toBe('4');
    expect(gutter.getLineNumberElement(8)?.textContent).toBe('3');

    // Moving cursor to line 8 recalculates relative numbers
    view.setSelection(new Selection(8, 1, 8, 1));
    expect(gutter.getLineNumberElement(8)?.textContent).toBe('8');
    expect(gutter.getLineNumberElement(5)?.textContent).toBe('3');
    expect(gutter.getLineNumberElement(5)?.classList.contains('relative-current-line-number')).toBe(false);

    // 3. 'interval' shows active line (8), multiples of 10 (10), and final line (15)
    view.setLineNumbers('interval');
    expect(gutter.getLineNumberElement(8)?.textContent).toBe('8');
    expect(gutter.getLineNumberElement(10)?.textContent).toBe('10');
    expect(gutter.getLineNumberElement(15)?.textContent).toBe('15');
    expect(gutter.getLineNumberElement(3)?.textContent).toBe('');

    // 4. 'off' hides line number elements and shrinks gutterWidth to lineDecorationsWidth (26px)
    view.updateOptions({ lineNumbers: 'off' });
    expect(gutter.getLineNumberElement(1)).toBeUndefined();
    expect(gutter.container.style.width).toBe('26px');

    // Switching back to 'on' restores line numbers and full gutterWidth
    view.updateOptions({ lineNumbers: 'on' });
    expect(gutter.getLineNumberElement(1)?.textContent).toBe('1');
    expect(parseInt(gutter.container.style.width, 10)).toBeGreaterThan(26);
  });

  it('keeps wrapped continuation view lines blank in relative mode', () => {
    const mount = new MockElement();
    const longLine = 'const x = ' + Array.from({ length: 25 }, (_, i) => `item_${i}`).join(' + ') + ';';
    const buffer = new PieceTreeTextBuffer(`${longLine}\nconst y = 2;\nconst z = 3;`, '\n');

    const view = new EditorView(mount as any, buffer, {
      wordWrap: 'on',
      lineNumbers: 'relative'
    });
    const gutter = (view as any).gutter;

    // Cursor on model line 2
    view.setSelection(new Selection(2, 1, 2, 1));
    const line2ViewPos = view.convertModelPositionToViewPosition(view.getPosition());
    expect(line2ViewPos.lineNumber).toBeGreaterThan(2);

    // View line 1 (first slice of model line 1) shows relative distance 1
    expect(gutter.getLineNumberElement(1)?.textContent).toBe('1');
    // View line 2 (wrapped continuation of model line 1) stays empty
    expect(gutter.getLineNumberElement(2)?.textContent).toBe('');
    // Active model line 2 shows its actual line number '2'
    expect(gutter.getLineNumberElement(line2ViewPos.lineNumber)?.textContent).toBe('2');
  });
});
