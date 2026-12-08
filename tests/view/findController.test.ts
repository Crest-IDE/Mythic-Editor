import { beforeEach, describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { Selection } from '../../src/core/model/Selection';
import { EditorView } from '../../src/view/EditorView';
import { setupMockDom } from '../helpers/mockDom';

describe('EditorView Find & Replace Integration', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    const env = setupMockDom({ width: 800, height: 600 });
    mount = env.createMount() as unknown as HTMLElement;
  });

  it('opens Find widget, seeds from selection, and navigates next/previous matches with wrap-around', () => {
    const buffer = new PieceTreeTextBuffer('alpha beta\nalpha gamma\nalpha delta', '\n');
    const editor = new EditorView(mount, buffer);

    editor.setSelection(new Selection(1, 1, 1, 6)); // "alpha"
    editor.openFind();

    expect(editor.findController.isVisible()).toBe(true);
    expect(editor.findController.state.searchString).toBe('alpha');
    expect(editor.findController.state.matchesCount).toBe(3);
    expect(editor.findController.state.matchesPosition).toBe(1);

    expect(editor.findNext()).toBe(true);
    expect(editor.findController.state.matchesPosition).toBe(2);
    expect(editor.getSelection().startLineNumber).toBe(2);
    expect((editor.touchSelectionController as unknown as { suppressSelectionUi: boolean }).suppressSelectionUi).toBe(true);

    expect(editor.findNext()).toBe(true);
    expect(editor.findController.state.matchesPosition).toBe(3);
    expect(editor.getSelection().startLineNumber).toBe(3);

    // Wraps back to first match
    expect(editor.findNext()).toBe(true);
    expect(editor.findController.state.matchesPosition).toBe(1);
    expect(editor.getSelection().startLineNumber).toBe(1);

    // Previous wraps to last match
    expect(editor.findPrevious()).toBe(true);
    expect(editor.findController.state.matchesPosition).toBe(3);
    expect(editor.getSelection().startLineNumber).toBe(3);

    editor.closeFind();
    expect(editor.findController.isVisible()).toBe(false);
  });

  it('replaces single match and supports atomic Replace All with single-step Undo', () => {
    const buffer = new PieceTreeTextBuffer('cat dog cat bird cat', '\n');
    const editor = new EditorView(mount, buffer);

    editor.openReplace();
    editor.findController.setSearchString('cat');
    editor.findController.setReplaceString('fox');

    expect(editor.findController.state.isReplaceRevealed).toBe(true);
    expect(editor.findController.state.matchesCount).toBe(3);

    // First replace() replaces match 1 because setSearchString(..., moveCursor: true) selected match 1
    expect(editor.findController.replace()).toBe(true);
    expect(buffer.getText()).toBe('fox dog cat bird cat');
    expect(editor.findController.state.matchesCount).toBe(2);

    // Replace All replaces remaining 2 matches atomically
    const replacedCount = editor.findController.replaceAll();
    expect(replacedCount).toBe(2);
    expect(buffer.getText()).toBe('fox dog fox bird fox');
    expect(editor.findController.state.matchesCount).toBe(0);

    // Single undo reverts Replace All
    editor.undo();
    expect(buffer.getText()).toBe('fox dog cat bird cat');
  });

  it('supports Find in Selection (searchScope)', () => {
    const buffer = new PieceTreeTextBuffer('foo\nfoo\nfoo\nfoo', '\n');
    const editor = new EditorView(mount, buffer);

    editor.openFind();
    editor.findController.setSearchString('foo');
    expect(editor.findController.state.matchesCount).toBe(4);

    editor.setSelection(new Selection(2, 1, 3, 4));
    editor.findController.toggleSearchScope();
    expect(editor.findController.state.matchesCount).toBe(2);

    editor.findController.toggleSearchScope();
    expect(editor.findController.state.matchesCount).toBe(4);
  });

  it('handles regex capture replacement and invalid regex error state', () => {
    const buffer = new PieceTreeTextBuffer('item_1 item_2', '\n');
    const editor = new EditorView(mount, buffer);

    editor.openReplace();
    editor.findController.toggleRegex();
    editor.findController.setSearchString('item_(\\d+)');
    editor.findController.setReplaceString('#$1');

    expect(editor.findController.state.matchesCount).toBe(2);
    editor.findController.replaceAll();
    expect(buffer.getText()).toBe('#1 #2');

    // Invalid regex should not throw and should clear matches
    editor.findController.setSearchString('([unclosed');
    expect(editor.findController.state.matchesCount).toBe(0);
    const widget = editor.findController.getWidget();
    const rowsWrap = widget?.element.childNodes[1] as unknown as HTMLElement | undefined;
    const findPart = (rowsWrap as unknown as { childNodes: HTMLElement[] } | undefined)?.childNodes[0];
    const findInputWrap = (findPart as unknown as { childNodes: HTMLElement[] } | undefined)?.childNodes[0];
    expect(findInputWrap?.classList.contains('has-error')).toBe(true);
  });

  it('adds top space for Find widget and preserves scrollTop when already scrolled', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
    const buffer = new PieceTreeTextBuffer(lines, '\n');
    const editor = new EditorView(mount, buffer);

    // Case 1: At top (scrollTop === 0), editor shifts down to make space
    editor.openFind();
    expect(editor.scrollContainer.scrollTop).toBe(0);
    expect(editor.getScrolledVisiblePosition({ lineNumber: 1, column: 1 } as never)?.top).toBe(38);

    // Toggling Replace increases top padding (38 -> 68)
    editor.openReplace();
    expect(editor.getScrolledVisiblePosition({ lineNumber: 1, column: 1 } as never)?.top).toBe(68);

    // Closing resets top padding back to 0
    editor.closeFind();
    expect(editor.getScrolledVisiblePosition({ lineNumber: 1, column: 1 } as never)?.top).toBe(0);

    // Case 2: Already scrolled (scrollTop === 200), opening Find (with Replace still toggled: 68px) compensates scrollTop
    editor.scrollContainer.scrollTop = 200;
    editor.openFind();
    expect(editor.scrollContainer.scrollTop).toBe(268);

    // Closing Find restores scrollTop back to 200
    editor.closeFind();
    expect(editor.scrollContainer.scrollTop).toBe(200);
  });

  it('does not steal focus back to editor when clicking inside Find widget after editing', () => {
    const buffer = new PieceTreeTextBuffer('hello world', '\n');
    const editor = new EditorView(mount, buffer);

    editor.openFind();
    editor.focus();

    let editorFocusCalls = 0;
    const inputCtrl = (editor as unknown as { inputController: { focus: () => void } }).inputController;
    const origFocus = inputCtrl.focus.bind(inputCtrl);
    inputCtrl.focus = () => {
      editorFocusCalls++;
      origFocus();
    };

    const widgetEl = editor.findController.getWidget()!.element as unknown as {
      dispatchEvent: (ev: unknown) => void;
    };
    const rowsWrap = (widgetEl as unknown as { childNodes: unknown[] }).childNodes[1] as unknown;
    const findPart = (rowsWrap as { childNodes: unknown[] }).childNodes[0] as unknown;
    const findInputWrap = (findPart as { childNodes: unknown[] }).childNodes[0] as unknown;
    const findInput = (findInputWrap as { childNodes: unknown[] }).childNodes[0] as unknown as {
      closest?: (sel: string) => unknown;
      dispatchEvent: (ev: { type: string; target?: unknown; button?: number; stopPropagation?: () => void; preventDefault?: () => void }) => void;
    };
    findInput.closest = (sel: string) => (sel.includes('.mythic-find-widget') ? widgetEl : null);

    // Simulate click bubbling on rootElement if not stopped, and on widget
    const clickEv = {
      type: 'click',
      target: findInput,
      button: 0,
      stopPropagation: () => {},
      preventDefault: () => {}
    };
    (editor.rootElement as unknown as { dispatchEvent: (ev: unknown) => void }).dispatchEvent(clickEv);
    expect(editorFocusCalls).toBe(0);
  });
});
