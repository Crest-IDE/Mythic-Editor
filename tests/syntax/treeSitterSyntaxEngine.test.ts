import { describe, it, expect, beforeAll } from 'vitest';
import { TreeSitterHighlighter } from '@mythic/syntax/TreeSitterHighlighter';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';

const CODE = 'const answer = 42;\nfunction getAnswer() { return answer; }';

function parse(code: string, language: string = 'javascript') {
  const highlighter = new TreeSitterHighlighter(language);
  const buffer = new PieceTreeTextBuffer(code, '\n');
  highlighter.update(buffer);
  return { highlighter, buffer };
}

describe('TreeSitterHighlighter multi-query SyntaxEngine foundation (P0)', () => {
  beforeAll(async () => {
    await TreeSitterHighlighter.init();
    const language = await TreeSitterHighlighter.loadLanguage('javascript');
    expect(language).not.toBeNull();

    // Two additional query types alongside the default 'highlights' query.
    TreeSitterHighlighter.registerQuery(
      'javascript',
      language!.query('(identifier) @variable'),
      'p0-identifiers'
    );
    TreeSitterHighlighter.registerQuery(
      'javascript',
      language!.query('(number) @constant.numeric'),
      'p0-numbers'
    );
  });

  it('registers multiple query types for one language without disturbing highlights', () => {
    const { highlighter } = parse(CODE);

    const identifiers = highlighter.captures('p0-identifiers');
    const identifierTexts = identifiers.map((c) => c.node.text);
    expect(identifierTexts).toContain('answer');
    expect(identifierTexts).toContain('getAnswer');
    expect(identifiers.every((c) => c.name === 'variable')).toBe(true);

    const numbers = highlighter.captures('p0-numbers');
    expect(numbers.length).toBeGreaterThan(0);
    expect(numbers.some((c) => c.name === 'constant.numeric' && c.node.text === '42')).toBe(true);

    // The default highlights query still resolves under its historical name.
    const highlights = highlighter.captures();
    expect(highlights.length).toBeGreaterThan(0);
    expect(highlights.some((c) => c.name.startsWith('keyword') && c.node.text === 'const')).toBe(true);
    expect(highlighter.captures('highlights').length).toBe(highlights.length);
  });

  it('exposes a read-only root node facade without leaking the underlying tree', () => {
    const { highlighter } = parse(CODE);

    const root = highlighter.getRootNode();
    expect(root).not.toBeNull();
    expect(root!.type).toBe('program');
    expect(root!.text).toBe(CODE);
    expect(root!.startPosition).toEqual({ row: 0, column: 0 });
    expect(root!.endPosition.row).toBe(1);
    expect(root!.children.length).toBeGreaterThan(0);
    expect(root!.namedChildren.length).toBeGreaterThan(0);
    expect(root!.firstNamedChild?.parent?.type).toBe('program');

    // The raw Parser.Tree / Parser.Query handles must never be reachable.
    const leaked = root as unknown as Record<string, unknown>;
    expect(leaked.tree).toBeUndefined();
    expect(leaked.delete).toBeUndefined();
    expect(leaked.edit).toBeUndefined();
    expect(leaked.walk).toBeUndefined();

    expect(Object.isFrozen(root)).toBe(true);
    expect(Object.isFrozen(root!.children)).toBe(true);
    expect(Object.isFrozen(root!.startPosition)).toBe(true);

    // A fresh root view of the same tree compares equal, a different node does not.
    expect(highlighter.getRootNode()?.equals(root!)).toBe(true);
    const answer = highlighter.nodeAtPoint({ lineNumber: 1, column: 7 });
    expect(root!.equals(answer!)).toBe(false);
  });

  it('looks up the smallest named node by 1-based position', () => {
    const { highlighter } = parse(CODE);

    const answer = highlighter.nodeAtPoint({ lineNumber: 1, column: 7 });
    expect(answer).not.toBeNull();
    expect(answer!.type).toBe('identifier');
    expect(answer!.text).toBe('answer');
    expect(answer!.parent?.type).toBe('variable_declarator');

    const getAnswer = highlighter.nodeAtPoint({ lineNumber: 2, column: 10 });
    expect(getAnswer!.type).toBe('identifier');
    expect(getAnswer!.text).toBe('getAnswer');
  });

  it('returns empty results instead of throwing when there is no tree or query', () => {
    const highlighter = new TreeSitterHighlighter('javascript');
    expect(highlighter.getRootNode()).toBeNull();
    expect(highlighter.nodeAtPoint({ lineNumber: 1, column: 1 })).toBeNull();
    expect(highlighter.captures()).toEqual([]);

    const { highlighter: empty } = parse('');
    expect(empty.getRootNode()).toBeNull();
    expect(empty.captures('p0-identifiers')).toEqual([]);

    const { highlighter: parsed } = parse(CODE);
    expect(parsed.captures('p0-does-not-exist')).toEqual([]);
  });

  it('scopes captures to a 1-based range and returns frozen results', () => {
    const { highlighter } = parse(CODE);

    const line2Identifiers = highlighter.captures('p0-identifiers', {
      start: { lineNumber: 2, column: 1 },
      end: { lineNumber: 2, column: 100 }
    });
    expect(line2Identifiers.length).toBeGreaterThan(0);
    expect(line2Identifiers.every((c) => c.node.startPosition.row === 1)).toBe(true);
    expect(line2Identifiers.map((c) => c.node.text)).toContain('getAnswer');
    expect(line2Identifiers.map((c) => c.node.text)).not.toContain('42');

    expect(Object.isFrozen(line2Identifiers)).toBe(true);
    expect(Object.isFrozen(line2Identifiers[0]!)).toBe(true);
    expect((line2Identifiers[0]!.node as unknown as Record<string, unknown>).tree).toBeUndefined();
  });

  it('keeps existing highlighting APIs working through the new registry', () => {
    const { highlighter } = parse(CODE);

    const line1Tokens = highlighter.getLineTokens(1);
    expect(line1Tokens).toBeDefined();
    expect(line1Tokens!.some((t) => t.type === 'keyword' && CODE.slice(t.startIndex, t.endIndex) === 'const')).toBe(true);
    expect(line1Tokens!.some((t) => t.type === 'number' && CODE.slice(t.startIndex, t.endIndex) === '42')).toBe(true);

    const line2Tokens = highlighter.getLineTokens(2);
    const line2 = CODE.split('\n')[1];
    expect(line2Tokens!.some((t) => t.type === 'function' && line2.slice(t.startIndex, t.endIndex) === 'getAnswer')).toBe(true);
  });

  it('invalidates stale node views across incremental edits and disposal', () => {
    const code = 'const a = 1;\nfunction foo() {\n  return a;\n}';
    const { highlighter, buffer } = parse(code);
    const rootBefore = highlighter.getRootNode();
    expect(rootBefore!.text).toBe(code);
    highlighter.prepareViewport(1, 4, 0);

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

    // Incremental highlighting still works (existing behaviour, regression).
    expect(highlighter.getLineTokens(2)?.some((t) => t.type === 'comment')).toBe(true);
    expect(highlighter.getLineTokens(3)?.some((t) => t.type === 'function')).toBe(true);

    // Views handed out before the edit must not silently read the old tree.
    expect(() => rootBefore!.text).toThrow(/no longer valid/);
    expect(() => rootBefore!.type).toThrow(/no longer valid/);
    expect(() => rootBefore!.equals(highlighter.getRootNode()!)).toThrow(/no longer valid/);

    const rootAfter = highlighter.getRootNode();
    expect(rootAfter).not.toBeNull();
    expect(rootAfter!.text).toContain('// inserted comment');
    expect(highlighter.nodeAtPoint({ lineNumber: 3, column: 10 })!.text).toBe('foo');

    highlighter.dispose();
    expect(() => rootAfter!.text).toThrow(/no longer valid/);
    expect(highlighter.getRootNode()).toBeNull();
    expect(highlighter.captures()).toEqual([]);
  });

  it('invalidates nested parent/child/sibling facades and separates instances by tree identity', () => {
    const code = 'const a = 1;\nfunction foo() {\n  return a;\n}';
    const { highlighter, buffer } = parse(code);
    const root = highlighter.getRootNode()!;
    const child = root.namedChildren[0]!;
    const grandchild = child.namedChildren[0]!;
    const sibling = root.namedChildren[1]!;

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

    expect(() => grandchild!.text).toThrow(/no longer valid/);
    expect(() => grandchild!.parent).toThrow(/no longer valid/);
    expect(() => child!.children).toThrow(/no longer valid/);
    expect(() => sibling!.nextSibling).toThrow(/no longer valid/);
    expect(() => grandchild!.equals(root)).toThrow(/no longer valid/);
    expect(highlighter.getRootNode()!.text).toContain('// inserted comment');

    // Same source in two highlighters belongs to different trees: never equal.
    const first = parse(CODE).highlighter.getRootNode()!;
    const second = parse(CODE).highlighter.getRootNode()!;
    expect(first.equals(second)).toBe(false);
    expect(first.equals(first)).toBe(true);
  });

  it('prevents external deletion of registry-owned queries and disposes replaced queries', async () => {
    const language = await TreeSitterHighlighter.loadLanguage('javascript');
    const owned = language!.query('(identifier) @variable');
    TreeSitterHighlighter.registerQuery('javascript', owned, 'p0-owned');

    expect(() => owned.delete()).toThrow(/registry-owned/);

    const { highlighter } = parse(CODE);
    const firstCaptures = highlighter.captures('p0-owned');
    expect(firstCaptures.some((c) => c.node.text === 'answer')).toBe(true);

    const loaded = await TreeSitterHighlighter.loadQuery(
      'javascript',
      './public/queries/javascript.scm',
      'p0-loaded-from-file'
    );
    expect(loaded).not.toBeNull();
    expect(() => loaded!.delete()).toThrow(/registry-owned/);
    expect(highlighter.captures('p0-loaded-from-file').length).toBeGreaterThan(0);

    const replacement = language!.query('(number) @constant.numeric');
    TreeSitterHighlighter.registerQuery('javascript', replacement, 'p0-owned');
    // White-box (web-tree-sitter 0.20 delete() zeroes the WASM handle): the
    // displaced query was disposed by the registry instead of leaking.
    expect((owned as unknown as Record<number, unknown>)[0]).toBe(0);

    const secondCaptures = highlighter.captures('p0-owned');
    expect(secondCaptures).not.toBe(firstCaptures);
    expect(secondCaptures.map((c) => c.node.text)).toEqual(['42']);
  });

  it('deduplicates concurrent loadQuery calls for the same query', async () => {
    const [first, second] = await Promise.all([
      TreeSitterHighlighter.loadQuery('javascript', './public/queries/javascript.scm', 'p0-concurrent'),
      TreeSitterHighlighter.loadQuery('javascript', './public/queries/javascript.scm', 'p0-concurrent')
    ]);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });

  it('caches captures per tree, query, and range without exposing mutable results', () => {
    const { highlighter, buffer } = parse(CODE);

    const first = highlighter.captures('p0-identifiers');
    expect(highlighter.captures('p0-identifiers')).toBe(first);
    expect(Object.isFrozen(first)).toBe(true);
    expect(() => (first as unknown as unknown[]).push(first[0])).toThrow();

    const line2Range = { start: { lineNumber: 2, column: 1 }, end: { lineNumber: 2, column: 100 } };
    const line2 = highlighter.captures('p0-identifiers', line2Range);
    expect(line2).not.toBe(first);
    expect(highlighter.captures('p0-identifiers', line2Range)).toBe(line2);

    const insertText = 'const inserted = 1;\n';
    buffer.insert(0, insertText);
    highlighter.update(buffer, {
      startIndex: 0,
      oldEndIndex: 0,
      newEndIndex: insertText.length,
      startPosition: { row: 0, column: 0 },
      oldEndPosition: { row: 0, column: 0 },
      newEndPosition: { row: 1, column: 0 }
    });

    const afterEdit = highlighter.captures('p0-identifiers');
    expect(afterEdit).not.toBe(first);
    expect(afterEdit.map((c) => c.node.text)).toContain('inserted');
    expect(highlighter.captures('p0-identifiers')).toBe(afterEdit);
  });

  it('does not cache captures from a partial (prefix) tree', async () => {
    const lines: string[] = [];
    let length = 0;
    for (let i = 0; length <= 128 * 1024; i++) {
      const line = `const v${i} = ${i};`;
      lines.push(line);
      length += line.length + 1;
    }

    const { highlighter } = parse(lines.join('\n'));
    // Still synchronously after update(): only the prefix tree exists.
    const partialFirst = highlighter.captures('p0-identifiers');
    const partialSecond = highlighter.captures('p0-identifiers');
    expect(partialSecond).not.toBe(partialFirst);

    await highlighter.waitForIdle();
    const fullFirst = highlighter.captures('p0-identifiers');
    expect(highlighter.captures('p0-identifiers')).toBe(fullFirst);
    expect(fullFirst.length).toBeGreaterThan(partialFirst.length);
    highlighter.dispose();
  });
});
