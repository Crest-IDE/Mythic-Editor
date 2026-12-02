import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { TreeSitterHighlighter } from '@mythic/syntax/TreeSitterHighlighter';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { Position } from '@mythic/core/model/Position';
import { EditorView } from '@mythic/view/EditorView';

class MockClassList {
  private classes = new Set<string>();
  add(...tokens: string[]) { tokens.forEach(t => this.classes.add(t)); }
  remove(...tokens: string[]) { tokens.forEach(t => this.classes.delete(t)); }
  contains(token: string) { return this.classes.has(token); }
  toggle(token: string, force?: boolean) {
    if (force === true) { this.classes.add(token); return true; }
    if (force === false) { this.classes.delete(token); return false; }
    if (this.classes.has(token)) { this.classes.delete(token); return false; }
    this.classes.add(token); return true;
  }
}

class MockNode {
  childNodes: MockNode[] = [];
  parentNode: MockNode | null = null;
  textContent = '';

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

  getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 480 }; }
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
  className = '';
  style: Record<string, string> = {};
  clientWidth = 320;
  clientHeight = 480;
  scrollTop = 0;
  scrollLeft = 0;
  readOnly = false;
  value = '';
  classList = new MockClassList();
}

class MockDocumentFragment extends MockNode {
  readonly isFragment = true;
}

function makeLargeJsDoc(lineCount: number): string {
  const lines: string[] = [];
  for (let i = 0; i < lineCount; i++) {
    lines.push(`const metric_${i} = computeTotal(${i}, "long_argument_to_exercise_word_wrapping_behavior");`);
  }
  return lines.join('\n');
}

describe('Large File Initial Load & Progressive Optimization', () => {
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

  it('TreeSitterHighlighter parses prefix immediately and completes full tree asynchronously on >128KB docs', async () => {
    const doc = makeLargeJsDoc(4000); // > 250KB
    expect(doc.length).toBeGreaterThan(128 * 1024);

    const buf = new PieceTreeTextBuffer(doc, '\n');
    const hl = new TreeSitterHighlighter('javascript');

    let asyncUpdates = 0;
    const unsub = hl.onAsyncUpdate(() => { asyncUpdates++; });

    hl.update(buf);
    expect(hl.isParsingAsync()).toBe(true);

    // Line 1 should already be syntax-highlighted synchronously via prefix preview!
    hl.prepareViewport(1, 30);
    const line1Tokens = hl.getLineTokens(1);
    expect(line1Tokens && line1Tokens.some(t => t.type === 'keyword')).toBe(true);

    // Wait for non-blocking time-sliced full parse completion
    await hl.waitForIdle();
    expect(hl.isParsingAsync()).toBe(false);
    expect(asyncUpdates).toBe(1);

    // Deep lines near EOF now tokenize accurately from full CST
    hl.prepareViewport(3980, 4000);
    const deepTokens = hl.getLineTokens(3995);
    expect(deepTokens && deepTokens.some(t => t.type === 'keyword')).toBe(true);

    unsub();
    hl.dispose();
  });

  it('EditorView handles background word-wrap progressively and on-demand revealLine on >2000 line files', async () => {
    const doc = makeLargeJsDoc(3500);
    const buf = new PieceTreeTextBuffer(doc, '\n');
    const view = new EditorView(new MockElement() as any, buf, {
      wordWrap: 'on',
      languageId: 'javascript'
    });

    // Initially, visible lines wrap immediately while remaining lines haven't inflated totalViewLines yet
    const initialViewLines = view.getTotalViewLines();
    expect(initialViewLines).toBeGreaterThanOrEqual(3500);

    // Jumping directly to a deep line wraps on demand before revealing
    view.revealLine(3200, 1, true);
    const revealedViewLines = view.getTotalViewLines();
    expect(revealedViewLines).toBeGreaterThan(initialViewLines);

    // Let background wrap & deferred scans finish
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(view.getTotalViewLines()).toBeGreaterThan(3500 * 1.5);
  });

  it('skips redundant setLanguage / setTokensProvider updates for the same buffer and grammar', () => {
    const buf = new PieceTreeTextBuffer('const a = 1;\nconst b = 2;', '\n');
    let updateCalls = 0;
    let setLangCalls = 0;
    const spyProvider = {
      getLanguage: () => 'javascript',
      setLanguage: () => { setLangCalls++; return true; },
      update: () => { updateCalls++; },
      getLineTokens: () => [],
      prepareViewport: () => {}
    };

    const view = new EditorView(new MockElement() as any, new PieceTreeTextBuffer('', '\n'), {
      languageId: 'javascript',
      tokensProvider: spyProvider
    });
    updateCalls = 0;
    setLangCalls = 0;

    // Mimics Crest-IDE openFile sequence: setBuffer -> setLanguage -> setTokensProvider
    view.setBuffer(buf);
    view.setLanguage('javascript');
    view.setTokensProvider(spyProvider);

    expect(updateCalls).toBe(1);
    expect(setLangCalls).toBe(0);
  });

  it('applies syntax highlighting on first open even when language WASM loads asynchronously after setLanguage()', async () => {
    const hl = new TreeSitterHighlighter('javascript');
    const jsBuf = new PieceTreeTextBuffer('const x = 1;', '\n');
    const view = new EditorView(new MockElement() as any, jsBuf, {
      languageId: 'javascript',
      tokensProvider: hl
    });

    // Open a Python file BEFORE 'python' grammar is loaded (Crest-IDE first-open flow)
    const pyBuf = new PieceTreeTextBuffer('def greet(name):\n    return "hi " + name', '\n');
    view.setBuffer(pyBuf);
    view.setLanguage('python');

    // While unloaded, parser is not ready for python
    expect(hl.isLanguageReady()).toBe(false);

    // Async grammar load finishes later, then Crest-IDE calls setLanguage + setTokensProvider
    const loaded = await TreeSitterHighlighter.loadLanguage('python');
    expect(loaded).not.toBeNull();
    expect(hl.setLanguage('python')).toBe(true);
    expect(hl.isLanguageReady()).toBe(true);

    view.setTokensProvider(hl);

    const tokens = view.getViewLineTokens(1);
    expect(tokens && tokens.some(t => t.type === 'keyword')).toBe(true);
    hl.dispose();
  });

  it('survives rapid consecutive Backspace + typing in >128KB files when tree.edit shrinks nodes to zero length', async () => {
    await TreeSitterHighlighter.loadLanguage('typescript');
    const doc = makeLargeJsDoc(3000); // > 128KB large-doc debounce path
    const buf = new PieceTreeTextBuffer(doc, '\n');
    const hl = new TreeSitterHighlighter('typescript');
    await hl.ready();

    const view = new EditorView(new MockElement() as any, buf, {
      languageId: 'typescript',
      tokensProvider: hl,
    });

    const initialLine1 = buf.getLineContent(1);
    // Position inside string/argument so 20 backspaces shrink multiple AST nodes to zero length
    view.setPosition(new Position(1, 35));
    for (let i = 0; i < 20; i++) {
      view.handleDeleteBackward();
    }
    expect(buf.getLineContent(1).length).toBe(initialLine1.length - 20);

    view.typeText('XYZ');
    expect(buf.getLineContent(1)).toContain('XYZ');
    hl.dispose();
  });

  it('virtualizes selectionOverlay on selectAll() in 100K-line files without creating 100K DOM nodes', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 100000; i++) {
      lines.push(`const row_${i} = ${i};`);
    }
    const buf = new PieceTreeTextBuffer(lines.join('\n'), '\n');
    const view = new EditorView(new MockElement() as any, buf, { languageId: 'typescript' });

    const t0 = performance.now();
    view.selectAll();
    const dt = performance.now() - t0;

    const selNodes = (view as any).selectionOverlay.container.childNodes.length;
    expect(selNodes).toBeGreaterThan(0);
    expect(selNodes).toBeLessThan(120);
    expect(dt).toBeLessThan(500);

    // Clearing selection also completes immediately
    view.setPosition(new Position(1, 1));
    expect((view as any).selectionOverlay.container.childNodes.length).toBe(0);
  });
});
