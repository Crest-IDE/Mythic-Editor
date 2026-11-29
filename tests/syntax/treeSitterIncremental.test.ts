import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { TreeSitterHighlighter } from '@mythic/syntax/TreeSitterHighlighter';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { EditorView } from '@mythic/view/EditorView';
import { Selection } from '@mythic/core/model/Selection';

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
  className: string = '';
  style: Record<string, string> = {};
  clientWidth = 800;
  clientHeight = 600;
  scrollTop = 0;
  scrollLeft = 0;
  readOnly = false;
  value = '';
  classList = new MockClassList();
}

class MockDocumentFragment extends MockNode {
  readonly isFragment = true;
}

describe('TreeSitterHighlighter Incremental & Viewport-Scoped Parsing', () => {
  beforeAll(async () => {
    await TreeSitterHighlighter.init();
    await TreeSitterHighlighter.loadLanguage('javascript');
  });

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

  it('scopes queries to prepareViewport window and avoids tokenizing far off-screen lines', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `const v_${i} = ${i};`);
    const buffer = new PieceTreeTextBuffer(lines.join('\n'), '\n');
    const highlighter = new TreeSitterHighlighter('javascript');

    highlighter.update(buffer);
    // Before viewport preparation, nothing is cached
    expect(highlighter.getLineTokensIfCached(1)).toBeUndefined();
    expect(highlighter.getLineTokensIfCached(250)).toBeUndefined();

    // Prepare viewport around lines 1..20 (overscan = 10 -> covers 1..30)
    highlighter.prepareViewport(1, 20, 10);
    expect(highlighter.getLineTokensIfCached(1)?.some(t => t.type === 'keyword')).toBe(true);
    expect(highlighter.getLineTokensIfCached(250)).toBeUndefined();

    // Scroll down to 240..260 -> now 250 gets tokenized on demand
    highlighter.prepareViewport(240, 260, 10);
    expect(highlighter.getLineTokensIfCached(250)?.some(t => t.type === 'number')).toBe(true);
  });

  it('incrementally updates AST via tree.edit and shifts/re-tokenizes lines across edits', () => {
    const code = 'const a = 1;\nfunction foo() {\n  return a;\n}';
    const buffer = new PieceTreeTextBuffer(code, '\n');
    const highlighter = new TreeSitterHighlighter('javascript');

    highlighter.update(buffer);
    highlighter.prepareViewport(1, 4, 0);

    // Insert a newline + comment at start of line 2 (offset 13)
    const insertText = '// inserted comment\n';
    buffer.insert(13, insertText);
    highlighter.update(buffer, {
      startIndex: 13,
      oldEndIndex: 13,
      newEndIndex: 13 + insertText.length,
      startPosition: { row: 1, column: 0 },
      oldEndPosition: { row: 1, column: 0 },
      newEndPosition: { row: 2, column: 0 }
    });

    const line2Tokens = highlighter.getLineTokens(2);
    expect(line2Tokens?.some(t => t.type === 'comment')).toBe(true);

    // Shifted line 3 is now `function foo() {`
    const line3Content = buffer.getLineContent(3);
    expect(line3Content).toBe('function foo() {');
    const line3Tokens = highlighter.getLineTokens(3);
    expect(line3Tokens?.some(t => t.type === 'keyword' && line3Content.slice(t.startIndex, t.endIndex) === 'function')).toBe(true);
    expect(line3Tokens?.some(t => t.type === 'function' && line3Content.slice(t.startIndex, t.endIndex) === 'foo')).toBe(true);
  });

  it('EditorView keeps Tree-sitter tokens synchronized across typing, Enter, and Backspace', () => {
    const mount = new MockElement();
    const highlighter = new TreeSitterHighlighter('javascript');
    const buffer = new PieceTreeTextBuffer('const x = 1;\nlet y = 2;', '\n');
    const editor = new EditorView(mount as any, buffer, {
      languageId: 'javascript',
      tokensProvider: highlighter
    });

    // Type 'return ' on line 2 after pressing Enter at end of line 1
    editor.setSelection(new Selection(1, 13, 1, 13));
    (editor as any).handleEnter();
    editor.typeText('return x;');

    const line2 = buffer.getLineContent(2);
    expect(line2).toBe('return x;');
    const line2Tokens = highlighter.getLineTokens(2);
    expect(line2Tokens?.some(t => t.type === 'keyword' && line2.slice(t.startIndex, t.endIndex) === 'return')).toBe(true);

    // Line 3 should still accurately highlight `let y = 2;`
    const line3 = buffer.getLineContent(3);
    expect(line3).toBe('let y = 2;');
    const line3Tokens = highlighter.getLineTokens(3);
    expect(line3Tokens?.some(t => t.type === 'keyword' && line3.slice(t.startIndex, t.endIndex) === 'let')).toBe(true);

    // Backspace removes ';' and preserves 'return' keyword
    editor.handleDeleteBackward();
    expect(buffer.getLineContent(2)).toBe('return x');
    expect(highlighter.getLineTokens(2)?.some(t => t.type === 'keyword')).toBe(true);
  });
});
