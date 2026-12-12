import { beforeEach, describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { Position } from '../../src/core/model/Position';
import { Selection } from '../../src/core/model/Selection';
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

  it('suspends highlights after document edits until the next navigation', () => {
    const editor = createEditor('foo bar foo baz foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(3);

    // Append another "foo": the edit suspends highlighting (cleared).
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 20, endLineNumber: 1, endColumn: 20 }, text: ' foo' },
    ]);
    expect(countOccurrences(editor)).toBe(0);

    // Navigation reactivates with the post-edit document state.
    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(4);

    // Rename the first occurrence: again suspends, then navigation recomputes.
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 4 }, text: 'food' },
    ]);
    expect(countOccurrences(editor)).toBe(0);

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1); // "food" (unique)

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

  it('same-length replacement suspends, then navigation recomputes', () => {
    const editor = createEditor('foo bar');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    // "bar" -> "foo": identical document length and line count.
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 5, endLineNumber: 1, endColumn: 8 }, text: 'foo' },
    ]);
    expect(countOccurrences(editor)).toBe(0); // suspended by the edit

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('same-length direct buffer edits on other lines suspend, then navigation recomputes', () => {
    const editor = createEditor('foo\nbar\nfoo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    // Mutate the buffer directly (no EditorView edit path, no selection change):
    // second "foo" on line 3 becomes "bar" with identical length/line count.
    editor.getBuffer().applyEdit(new Range(3, 1, 3, 4), 'bar');
    editor.render();
    expect(countOccurrences(editor)).toBe(0); // suspended

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    editor.dispose();
  });

  it('multiple same-length edits before the next render suspend once, then navigation recomputes', () => {
    const editor = createEditor('foo bar baz');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    const buffer = editor.getBuffer();
    buffer.applyEdit(new Range(1, 5, 1, 8), 'foo'); // bar -> foo
    buffer.applyEdit(new Range(1, 9, 1, 12), 'foo'); // baz -> foo
    buffer.applyEdit(new Range(1, 9, 1, 12), 'bar'); // second foo -> bar (undo last)

    editor.render();
    expect(countOccurrences(editor)).toBe(0); // one suspension transition

    editor.setPosition(new Position(1, 1));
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

  it('scroll-only renders reuse the cache and respect suspension', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    const before = getOccurrenceItems(editor);
    expect(before).toHaveLength(2);

    // Scroll-only renders must not recompute the search.
    editor.render(true);
    editor.render(true);
    expect(getOccurrenceItems(editor)).toBe(before);

    // A same-length direct buffer edit suspends even on scroll-only renders.
    editor.getBuffer().applyEdit(new Range(1, 5, 1, 8), 'foo');
    editor.render(true);
    expect(countOccurrences(editor)).toBe(0);
    expect(getOccurrenceItems(editor)).toBeUndefined();

    // Further scroll-only renders while suspended trigger no searches.
    editor.render(true);
    expect(getOccurrenceItems(editor)).toBeUndefined();

    // Navigation recomputes against the edited document.
    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(3);

    editor.dispose();
  });

  it('typing clears occurrences and leaves them cleared until navigation', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.typeText('x'); // "xfoo bar foo", cursor inside "xfoo"
    expect(countOccurrences(editor)).toBe(0);

    // No settle-refresh: further renders (incl. scroll-only) stay cleared.
    editor.render();
    editor.render(true);
    expect(countOccurrences(editor)).toBe(0);

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1); // "xfoo" (unique)

    editor.dispose();
  });

  it('delete and paste suspend highlighting', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    // Delete the second "foo" via a transactional edit.
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 12 }, text: '' },
    ]);
    expect(countOccurrences(editor)).toBe(0);

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    // Paste-like multi-character insert at end of line ("foo bar " -> "foo bar foo").
    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 9 }, text: 'foo' },
    ]);
    expect(countOccurrences(editor)).toBe(0);

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('undo and redo keep highlighting suspended', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.applyEdits([
      { range: { startLineNumber: 1, startColumn: 12, endLineNumber: 1, endColumn: 12 }, text: 'x' },
    ]);
    expect(countOccurrences(editor)).toBe(0); // suspended by the edit

    expect(editor.undo()).toBe(true);
    expect(countOccurrences(editor)).toBe(0); // still suspended after undo

    expect(editor.redo()).toBe(true);
    expect(countOccurrences(editor)).toBe(0); // still suspended after redo

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1); // appended "x" turned second "foo" into "foox"

    editor.dispose();
  });

  it('buffer replacement resets suspension and computes for the new document', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.typeText('x'); // suspend in document A
    expect(countOccurrences(editor)).toBe(0);

    // Switch documents: suspension must not leak; new doc starts ACTIVE and
    // computes at its initial (1,1) selection without any navigation.
    editor.setBuffer(new PieceTreeTextBuffer('baz baz qux', '\n'));
    expect(countOccurrences(editor)).toBe(2); // "baz" x2

    editor.dispose();
  });

  it('setBuffer with the same buffer does not reset suspension', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    editor.typeText('x'); // suspend
    expect(countOccurrences(editor)).toBe(0);

    editor.setBuffer(editor.getBuffer());
    expect(countOccurrences(editor)).toBe(0); // still suspended

    editor.render();
    expect(countOccurrences(editor)).toBe(0);

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1); // "xfoo"

    editor.dispose();
  });

  it('a new buffer with the same version and text gets a fresh computation', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    const before = getOccurrenceItems(editor);
    expect(before).toHaveLength(2);

    // Same text, same version number (0), different buffer identity:
    // must not cache-hit against the old document's items.
    editor.setBuffer(new PieceTreeTextBuffer('foo bar foo', '\n'));
    expect(countOccurrences(editor)).toBe(2);
    expect(getOccurrenceItems(editor)).not.toBe(before);

    editor.dispose();
  });

  // --- L2: origin tracking ---

  it('edit followed immediately by navigation highlights the updated word (BUG-1)', () => {
    const editor = createEditor('foo bar');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1);

    // Direct buffer edit with NO intermediate render, then navigation.
    editor.getBuffer().applyEdit(new Range(1, 5, 1, 8), 'foo');
    editor.setPosition(new Position(1, 1));

    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('selection sync acts as navigation; explicit edit-origin stays suspended', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.typeText('x'); // suspends ("xfoo bar foo")
    expect(countOccurrences(editor)).toBe(0);

    // Direct sync calls represent the InputController selectionchange
    // listener path, which guarantees non-composing, text-unchanged cursor
    // movement (e.g. Gboard spacebar glide) — navigation, so highlights
    // restore. (Composition itself is covered via the real InputController
    // pathway in gboardSpacebarSwipe.test.ts.)
    const syncFromIme = (editor as any).handleInputSelectionOffsetChange.bind(editor);
    syncFromIme(1, 1); // inside "xfoo"
    expect(countOccurrences(editor)).toBe(1);
    syncFromIme(6, 6); // inside "bar"
    expect(countOccurrences(editor)).toBe(1);

    // Repeated explicit edit-origin selections suspend and never unsuspend.
    editor.setSelection(new Selection(1, 2, 1, 2), 'edit');
    expect(countOccurrences(editor)).toBe(0);
    editor.setSelection(new Selection(1, 6, 1, 6), 'edit');
    expect(countOccurrences(editor)).toBe(0);

    // Navigation restores.
    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1); // "xfoo"

    editor.dispose();
  });

  it('overtype suspends highlighting without any buffer mutation', () => {
    const editor = createEditor('foo(bar)');

    editor.setPosition(new Position(1, 8)); // before ")", inside "bar"
    expect(countOccurrences(editor)).toBe(1);

    const versionBefore = editor.getBuffer().getVersionId();
    editor.typeText(')'); // auto-close overtype: cursor skips ")", no edit
    expect(editor.getBuffer().getVersionId()).toBe(versionBefore);
    expect(editor.getBuffer().getText()).toBe('foo(bar)');
    expect(countOccurrences(editor)).toBe(0); // explicitly suspended

    editor.render();
    expect(countOccurrences(editor)).toBe(0);

    // Direct sync calls represent the InputController listener path, which
    // only forwards non-composing, text-unchanged cursor movement — that is
    // navigation, so it restores highlighting. (Actual composition
    // swallowing is covered via the real pathway in gboardSpacebarSwipe.)
    (editor as any).handleInputSelectionOffsetChange(1, 1);
    expect(countOccurrences(editor)).toBe(1); // "foo"

    // Navigation restores.
    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(1); // "foo"

    editor.dispose();
  });

  it('snippet insert stays suspended; tabstop navigation restores highlights', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 12)); // end of document
    editor.insertSnippet(' ${1:foo}'); // appends " foo", selects inserted "foo" (edit-origin)
    expect(countOccurrences(editor)).toBe(0);

    // Tab to the next (final) tabstop = navigation.
    (editor as any).suggestController.handleKeyDown({
      key: 'Tab',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      code: 'Tab',
      preventDefault() {},
    });
    expect(countOccurrences(editor)).toBe(3);

    editor.dispose();
  });

  it('find replace selects the next match (navigation); find next keeps highlights', () => {
    const editor = createEditor('foo bar foo baz foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(3);

    editor.openReplace();
    editor.findController.setSearchString('foo');
    editor.findController.setReplaceString('qux');
    expect(editor.findController.replace()).toBe(true);

    // replace() edits (edit-origin placement), then research(true) selects the
    // next match (navigation): remaining two "foo"s highlighted, first at col 9.
    const items = getOccurrenceItems(editor) as { startColumn: number }[] | undefined;
    expect(items).toHaveLength(2);
    expect(items?.[0].startColumn).toBe(9);

    editor.findNext();
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('keyboard navigation restores highlights after typing', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    editor.typeText('x'); // suspends, cursor inside "xfoo"
    expect(countOccurrences(editor)).toBe(0);

    expect(editor.handleKey('RIGHT')).toBe(true);
    expect(countOccurrences(editor)).toBe(1); // "xfoo"

    editor.dispose();
  });

  // --- L3: selection shape / word-containment guard ---

  it('highlights when the selection is wholly inside one word', () => {
    const editor = createEditor('foo bar foo');

    editor.setSelection(new Selection(1, 2, 1, 3)); // "oo" inside first "foo"
    expect(countOccurrences(editor)).toBe(2);

    editor.setSelection(new Selection(1, 1, 1, 4)); // exactly the first "foo"
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('clears highlights for a multi-word selection', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.setSelection(new Selection(1, 1, 1, 8)); // "foo bar"
    expect(countOccurrences(editor)).toBe(0);

    editor.dispose();
  });

  it('clears highlights for a multiline selection', () => {
    const editor = createEditor('foo bar\nfoo baz');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.setSelection(new Selection(1, 3, 2, 2));
    expect(countOccurrences(editor)).toBe(0);

    editor.dispose();
  });

  it('clears highlights when the selection extends beyond its word', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    // Starts after "foo" (on the space) and extends into "bar".
    editor.setSelection(new Selection(1, 4, 1, 10));
    expect(countOccurrences(editor)).toBe(0);

    // Starts inside "foo" but extends past its end into "bar".
    editor.setSelection(new Selection(1, 2, 1, 6));
    expect(countOccurrences(editor)).toBe(0);

    editor.dispose();
  });

  it('valid navigation restores highlights after an invalid selection', () => {
    const editor = createEditor('foo bar foo');

    editor.setSelection(new Selection(1, 1, 1, 8)); // multi-word: cleared, still ACTIVE
    expect(countOccurrences(editor)).toBe(0);
    expect((editor as any).occurrencesSuspended).toBe(false);

    editor.setPosition(new Position(1, 10)); // caret inside second "foo"
    expect(countOccurrences(editor)).toBe(2);

    editor.dispose();
  });

  it('invalid selection does not unsuspend edit-suspended highlighting', () => {
    const editor = createEditor('foo bar foo');

    editor.setPosition(new Position(1, 1));
    expect(countOccurrences(editor)).toBe(2);

    editor.typeText('x'); // edit-suspends ("xfoo bar foo")
    expect(countOccurrences(editor)).toBe(0);
    expect((editor as any).occurrencesSuspended).toBe(true);

    // Navigation to a multi-word selection: still invalid shape, must stay suspended.
    editor.setSelection(new Selection(1, 1, 1, 9));
    expect(countOccurrences(editor)).toBe(0);
    expect((editor as any).occurrencesSuspended).toBe(true);

    editor.render();
    expect((editor as any).occurrencesSuspended).toBe(true);

    // Valid navigation finally unsuspends and highlights.
    editor.setPosition(new Position(1, 6)); // inside "bar"
    expect((editor as any).occurrencesSuspended).toBe(false);
    expect(countOccurrences(editor)).toBe(1);

    editor.dispose();
  });
});
