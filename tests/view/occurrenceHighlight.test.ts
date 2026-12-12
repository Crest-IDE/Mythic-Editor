import { beforeEach, describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { Position } from '../../src/core/model/Position';
import { Range } from '../../src/core/model/Range';
import { EditorView } from '../../src/view/EditorView';
import { setupMockDom, MockElement } from '../helpers/mockDom';

function countOccurrenceElements(editor: EditorView): number {
  const element = (editor as unknown as { occurrenceDecorations: { element: MockElement } })
    .occurrenceDecorations.element;
  return element.childNodes.filter(
    (node) => (node as MockElement).className === 'mythic-deco-occurrence'
  ).length;
}

// NOTE: the mock DOM does not clear childNodes on innerHTML='', so rendered
// decoration elements accumulate across renders. Count the decoration items
// (the actual model) instead; DOM classes are smoke-checked on first render.
function countOccurrences(editor: EditorView): number {
  const items = occurrenceCollections(editor).get('mythic-occurrences:occurrences') as
    | unknown[]
    | undefined;
  return items?.length ?? 0;
}

function getOccurrenceItems(editor: EditorView): unknown[] | undefined {
  return occurrenceCollections(editor).get('mythic-occurrences:occurrences') as unknown[] | undefined;
}

function occurrenceCollections(editor: EditorView): Map<string, unknown> {
  return (editor as unknown as { occurrenceDecorations: { collections: Map<string, unknown> } })
    .occurrenceDecorations.collections;
}

describe('EditorView occurrence highlighting', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    const env = setupMockDom({ width: 800, height: 600 });
    mount = env.createMount() as unknown as HTMLElement;
  });

  function createEditor(text: string): EditorView {
    return new EditorView(mount, new PieceTreeTextBuffer(text, '\n'));
  }

  it('highlights all occurrences of the word under the cursor', () => {
    const editor = createEditor('foo bar foo\nbaz foo qux');

    // Initial cursor (1,1) is inside the first "foo": constructor render
    // already painted the three occurrence elements.
    expect(countOccurrenceElements(editor)).toBe(3);

    // Cursor inside the first "foo".
    editor.setPosition(new Position(1, 2));

    expect(countOccurrences(editor)).toBe(3);
    editor.dispose();
  });

  it('highlights a unique word once and clears when the cursor leaves words', () => {
    // Two spaces after "alpha": column 7 is a genuine non-word position
    // (cursor immediately after a word still counts as inside that word).
    const editor = createEditor('alpha  beta gamma');

    editor.setPosition(new Position(1, 9)); // inside "beta" (occurs once)
    expect(countOccurrences(editor)).toBe(1);

    editor.setPosition(new Position(1, 7)); // second space: not inside any word
    expect(countOccurrences(editor)).toBe(0);

    editor.setPosition(new Position(1, 14)); // inside "gamma"
    expect(countOccurrences(editor)).toBe(1);

    editor.dispose();
  });

  it('updates highlights when the cursor moves between words', () => {
    const editor = createEditor('foo bar foo\nbar bar foo');

    editor.setPosition(new Position(1, 1)); // "foo" x3
    expect(countOccurrences(editor)).toBe(3);

    editor.setPosition(new Position(1, 5)); // "bar" x3
    expect(countOccurrences(editor)).toBe(3);

    // Prove the highlighted ranges moved: first occurrence decoration starts at col 5.
    const items = occurrenceCollections(editor).get('mythic-occurrences:occurrences') as
      | { startLineNumber: number; startColumn: number }[]
      | undefined;
    expect(items?.[0].startColumn).toBe(5);

    editor.setPosition(new Position(2, 6)); // second "bar" on line 2: same set
    expect(countOccurrences(editor)).toBe(3);

    editor.dispose();
  });

  it('updates highlights after document edits', () => {
    const editor = createEditor('foo bar foo baz foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(3);

    // Append another "foo"; the edit leaves the cursor inside it.
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 20, endLineNumber: 1, endColumn: 20 }, text: ' foo' },
    ]);
    expect(countOccurrences(editor)).toBe(4);

    // Rename the remaining occurrences under the cursor's word by editing the first one.
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4 }, text: 'food' },
    ]);
    // Cursor is still near column 1, now inside "food" (unique).
    expect(countOccurrences(editor)).toBe(1);

    editor.dispose();
  });

  it('handles an empty document and whitespace-only lines', () => {
    const editor = createEditor('');
    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(0);
    editor.dispose();

    const wsEditor = createEditor('   \n\t  ');
    wsEditor.setPosition(new Position(1, 2));
    expect(countOccurrences(wsEditor)).toBe(0);
    wsEditor.dispose();
  });

  it('does not highlight occurrences in other editor instances', () => {
    const env = setupMockDom({ width: 800, height: 600 });
    const mountA = env.createMount() as unknown as HTMLElement;
    const mountB = env.createMount() as unknown as HTMLElement;

    const editorA = new EditorView(mountA, new PieceTreeTextBuffer('foo bar foo', '\n'));
    const editorB = new EditorView(mountB, new PieceTreeTextBuffer('foo bar', '\n'));

    editorA.setPosition(new Position(1, 1));
    expect(countOccurrences(editorA)).toBe(2);
    // B's initial cursor is inside its own "foo" (1 occurrence); A's move must not affect B.
    expect(countOccurrences(editorB)).toBe(1);

    editorB.setPosition(new Position(1, 5)); // "bar" in B only
    expect(countOccurrences(editorB)).toBe(1);
    expect(countOccurrences(editorA)).toBe(2);

    editorA.dispose();
    editorB.dispose();
  });

  it('dispose() clears occurrence decorations and stops further updates', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);
    expect(occurrenceCollections(editor).has('mythic-occurrences:occurrences')).toBe(true);

    editor.dispose();
    expect(occurrenceCollections(editor).has('mythic-occurrences:occurrences')).toBe(false);

    // After disposal, cursor moves/render no longer resurrect highlights.
    editor.setPosition(new Position(1, 5));
    editor.render();
    expect(occurrenceCollections(editor).has('mythic-occurrences:occurrences')).toBe(false);
    expect(countOccurrences(editor)).toBe(0);

    expect(() => editor.dispose()).not.toThrow();
  });

  it('recomputes after a same-length replacement that creates an occurrence', () => {
    const editor = createEditor('foo bar');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    // "bar" -> "foo": identical document length and line count.
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 5, endLineNumber: 1, endColumn: 8 }, text: 'foo' },
    ]);
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('recomputes after same-length direct buffer edits on other lines', () => {
    const editor = createEditor('foo\nbar\nfoo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    // Mutate the buffer directly (no EditorView edit path, no selection change):
    // second "foo" on line 3 becomes "bar" with identical length/line count.
    editor.getBuffer().applyEdit(new Range(3, 1, 3, 4), 'bar');
    editor.render();
    expect(countOccurrences(editor)).toBe(1);

    editor.dispose();
  });

  it('applies multiple same-length edits made before the next render', () => {
    const editor = createEditor('foo bar baz');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    const buffer = editor.getBuffer();
    buffer.applyEdit(new Range(1, 5, 1, 8), 'foo'); // bar -> foo
    buffer.applyEdit(new Range(1, 9, 1, 12), 'foo'); // baz -> foo
    buffer.applyEdit(new Range(1, 9, 1, 12), 'bar'); // second foo -> bar (undo last)

    editor.render();
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('does not recompute when the cursor moves without document edits', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    const before = getOccurrenceItems(editor);
    expect(before).toHaveLength(2);

    editor.setPosition(new Position(1, 2)); // still inside first "foo"
    expect(getOccurrenceItems(editor)).toBe(before);

    editor.setPosition(new Position(1, 10)); // inside second "foo", same word
    expect(getOccurrenceItems(editor)).toBe(before);

    editor.dispose();
  });

  it('scroll-only renders reuse the cache but still pick up version changes', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    const before = getOccurrenceItems(editor);
    expect(before).toHaveLength(2);

    // Scroll-only renders must not recompute the search.
    editor.render(true);
    editor.render(true);
    expect(getOccurrenceItems(editor)).toBe(before);

    // A same-length direct buffer edit invalidates the cache even for
    // scroll-only renders ("bar" -> "foo" creates a third occurrence).
    editor.getBuffer().applyEdit(new Range(1, 5, 1, 8), 'foo');
    editor.render(true);
    expect(countOccurrences(editor)).toBe(3);
    expect(getOccurrenceItems(editor)).not.toBe(before);

    editor.dispose();
  });
});
