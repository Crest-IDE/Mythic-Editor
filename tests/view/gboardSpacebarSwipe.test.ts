import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { Position } from '@mythic/core/model/Position';
import { Selection } from '@mythic/core/model/Selection';
import { EditorView } from '@mythic/view/EditorView';
import { setupMockDom, MockElement } from '../helpers/mockDom';

function setupInteractiveTextAreaEnv() {
  const setup = setupMockDom({ width: 412, height: 600 });
  const docListeners = new Map<string, Array<() => void>>();

  const origCreateElement = (globalThis as any).document.createElement;
  let activeEl: any = null;

  (globalThis as any).document.addEventListener = (type: string, cb: () => void) => {
    const arr = docListeners.get(type) ?? [];
    arr.push(cb);
    docListeners.set(type, arr);
  };
  (globalThis as any).document.removeEventListener = (type: string, cb: () => void) => {
    const arr = docListeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(cb);
    if (idx !== -1) arr.splice(idx, 1);
  };
  Object.defineProperty((globalThis as any).document, 'activeElement', {
    configurable: true,
    get: () => activeEl
  });

  (globalThis as any).document.createElement = (tag: string) => {
    const el = origCreateElement(tag) as MockElement & {
      selectionStart: number;
      selectionEnd: number;
      setSelectionRange: (s: number, e: number) => void;
    };
    if (tag === 'textarea') {
      el.selectionStart = 0;
      el.selectionEnd = 0;
      el.setSelectionRange = (s: number, e: number) => {
        el.selectionStart = s;
        el.selectionEnd = e;
      };
      el.focus = () => {
        activeEl = el;
      };
      el.blur = () => {
        if (activeEl === el) activeEl = null;
      };
    }
    return el;
  };

  return {
    createMount: setup.createMount,
    fireSelectionChange: () => {
      for (const cb of [...(docListeners.get('selectionchange') ?? [])]) {
        cb();
      }
    }
  };
}

describe('Gboard Spacebar Cursor Swipe & Surrounding TextArea Window', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-07T04:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('syncs surrounding text into hidden textarea and tracks Gboard spacebar selectionchange left/right & across lines', () => {
    const env = setupInteractiveTextAreaEnv();
    const mount = env.createMount();
    const code = 'const alpha = 1;\nconst beta = 2;';
    const buf = new PieceTreeTextBuffer(code, '\n');
    const editor = new EditorView(mount as unknown as HTMLElement, buf, { languageId: 'typescript' });

    editor.setPosition(new Position(1, 10)); // between 'al' and 'pha' (offset 9)
    editor.focus();

    const ta = (editor as any).inputController.textArea;
    expect(ta.value).toBe(code);
    expect(ta.selectionStart).toBe(9);
    expect(ta.selectionEnd).toBe(9);

    // Wait past the 100ms programmatic ignore guard, then simulate Gboard spacebar swipe left by 3 chars
    vi.advanceTimersByTime(150);
    ta.setSelectionRange(6, 6);
    env.fireSelectionChange();

    expect(editor.getPosition().lineNumber).toBe(1);
    expect(editor.getPosition().column).toBe(7); // offset 6 -> col 7

    // Simulate continuous Gboard glide across newline onto line 2 (~16ms frame later)
    vi.advanceTimersByTime(16);
    ta.setSelectionRange(24, 24);
    env.fireSelectionChange();

    expect(editor.getPosition().lineNumber).toBe(2);
    expect(editor.getPosition().column).toBe(8);
  });

  it('supports long-line window recentering, surrogate-pair safety, and collapsed fold skipping during spacebar glide', () => {
    const env = setupInteractiveTextAreaEnv();
    const mount = env.createMount();
    const longPrefix = 'x'.repeat(200);
    const code = [
      'function block() {',
      '  const hidden = 1;',
      '}',
      `${longPrefix}🚀end`
    ].join('\n');
    const buf = new PieceTreeTextBuffer(code, '\n');
    const editor = new EditorView(mount as unknown as HTMLElement, buf, {
      languageId: 'typescript',
      folding: true
    });

    editor.foldAt(1);
    editor.setPosition(new Position(4, longPrefix.length + 3)); // right after 🚀
    editor.focus();

    const ta = (editor as any).inputController.textArea;
    vi.advanceTimersByTime(150);

    // Simulate landing right inside the surrogate pair of 🚀 -> must snap cleanly to boundary
    const ctx = (editor as any).inputController.getContextWindow();
    const rocketOffset = code.indexOf('🚀');
    const insideRocketLocal = rocketOffset + 1 - ctx.baseOffset;
    ta.setSelectionRange(insideRocketLocal, insideRocketLocal);
    env.fireSelectionChange();

    expect(editor.getPosition().lineNumber).toBe(4);
    expect(editor.getPosition().column).toBe(longPrefix.length + 1); // snapped before 🚀, never inside surrogate

    // Simulate Gboard sliding backwards into folded hidden line 2 -> must snap out of hidden line
    editor.setPosition(new Position(3, 1));
    vi.advanceTimersByTime(150);
    const ctx2 = (editor as any).inputController.getContextWindow();
    const hiddenOffset = buf.getOffsetAt(new Position(2, 5)) - ctx2.baseOffset;
    ta.setSelectionRange(hiddenOffset, hiddenOffset);
    env.fireSelectionChange();
    expect(editor.isLineHidden(editor.getPosition().lineNumber)).toBe(false);
  });

  it('diffs fallback textarea input (Gboard autocorrect/insertion) without duplicating surrounding window text', () => {
    const env = setupInteractiveTextAreaEnv();
    const mount = env.createMount();
    const buf = new PieceTreeTextBuffer('const helo = 1;', '\n');
    const editor = new EditorView(mount as unknown as HTMLElement, buf, { languageId: 'typescript' });

    editor.setPosition(new Position(1, 11)); // after 'helo'
    editor.focus();

    const ta = (editor as any).inputController.textArea;
    // Simulate Gboard autocorrect modifying 'helo' -> 'hello' directly in textarea.value and firing 'input'
    ta.value = 'const hello = 1;';
    ta.setSelectionRange(11, 11);
    ta.dispatchEvent({ type: 'input' });

    expect(buf.getText()).toBe('const hello = 1;');
    expect(editor.getPosition().column).toBe(12);
    expect(ta.value).toBe('const hello = 1;');
  });

  it('suppresses floating toolbar and selection handles during Gboard Backspace swipe range selection', () => {
    const env = setupInteractiveTextAreaEnv();
    const mount = env.createMount();
    const buf = new PieceTreeTextBuffer('const alpha = 1;', '\n');
    const editor = new EditorView(mount as unknown as HTMLElement, buf, { languageId: 'typescript' });

    editor.setPosition(new Position(1, 12)); // right after 'alpha'
    editor.focus();

    const ta = (editor as any).inputController.textArea;
    vi.advanceTimersByTime(150);

    // Simulate Gboard Backspace drag selecting 'alpha' (offsets 6..11)
    ta.setSelectionRange(6, 11);
    env.fireSelectionChange();

    expect(editor.getSelection().isEmpty()).toBe(false);
    expect(editor.getSelectedText()).toBe('alpha');

    const tsc = editor.touchSelectionController;
    tsc.updateUiNow();
    expect(tsc.floatingToolbar.classList.contains('visible')).toBe(false);
    expect(tsc.startHandle.classList.contains('visible')).toBe(false);
    expect(tsc.endHandle.classList.contains('visible')).toBe(false);

    // Collapsing selection (e.g. after Backspace release deletes text) resets suppression
    editor.setPosition(new Position(1, 7));
    editor.setSelection(new Selection(1, 7, 1, 12));
    tsc.updateUiNow();
    expect(tsc.floatingToolbar.classList.contains('visible')).toBe(true);
  });

  it('spacebar glide restores occurrence highlighting; composition stays suspended', () => {
    const env = setupInteractiveTextAreaEnv();
    const mount = env.createMount();
    const buf = new PieceTreeTextBuffer('foo bar foo', '\n');
    const editor = new EditorView(mount as unknown as HTMLElement, buf);
    const occCount = () =>
      ((editor as any).occurrenceDecorations.collections.get('mythic-occurrences:occurrences') as
        | unknown[]
        | undefined)?.length ?? 0;

    editor.setPosition(new Position(1, 1));
    editor.focus();
    expect(occCount()).toBe(2); // "foo" x2

    // Typing suspends occurrence highlighting.
    editor.typeText('x'); // "xfoo bar foo"
    expect(occCount()).toBe(0);

    const ta = (editor as any).inputController.textArea;
    vi.advanceTimersByTime(150); // past the programmatic-selection ignore window

    // Gboard spacebar glide into "bar" (offset 6) behaves like navigation.
    ta.setSelectionRange(6, 6);
    env.fireSelectionChange();
    expect(editor.getPosition().column).toBe(7);
    expect(occCount()).toBe(1); // "bar" restored immediately

    // During IME composition, selection syncs are swallowed entirely...
    ta.dispatchEvent({ type: 'compositionstart' });
    ta.setSelectionRange(1, 1);
    env.fireSelectionChange();
    expect(editor.getPosition().column).toBe(7); // editor selection unchanged

    // ...and committing the composition is an edit that suspends again.
    ta.dispatchEvent({ type: 'compositionend', data: 'y' });
    expect(occCount()).toBe(0);

    // A later spacebar glide restores highlighting for the new word.
    vi.advanceTimersByTime(150);
    ta.setSelectionRange(1, 1); // inside "xfoo"
    env.fireSelectionChange();
    expect(editor.getPosition().column).toBe(2);
    expect(occCount()).toBe(1); // "xfoo"

    editor.dispose();
  });
});
