import { describe, it, expect, beforeEach } from 'vitest';
import { DiffEditorView } from '@mythic/view/DiffEditorView';
import { setupMockDom, MockElement } from '../helpers/mockDom';

describe('DiffEditorView (Side-by-Side & Mobile Inline)', () => {
  let createMount: () => MockElement;

  beforeEach(() => {
    const setup = setupMockDom({ width: 960, height: 600 });
    createMount = setup.createMount;
  });

  it('renders side-by-side on wide screens and auto-switches to inline on narrow mobile screens', () => {
    const wideMount = createMount();
    wideMount.clientWidth = 960;

    const diff = new DiffEditorView(wideMount as unknown as HTMLElement, {
      originalText: 'a\nb\nc',
      modifiedText: 'a\nB\nc',
      languageId: 'typescript'
    });

    expect(diff.isSideBySide()).toBe(true);
    expect(diff.getDiffResult().hunks).toBe(1);
    expect(diff.getChanges()[0].kind).toBe('modify');

    // Narrow mobile mount (< 640px) automatically selects inline mode
    const mobileMount = createMount();
    mobileMount.clientWidth = 412;

    const mobileDiff = new DiffEditorView(mobileMount as unknown as HTMLElement, {
      originalText: 'line1\nline2\nline3',
      modifiedText: 'line1\nline2_mod\nline3\nline4',
      languageId: 'typescript'
    });

    expect(mobileDiff.isSideBySide()).toBe(false);
    expect(mobileDiff.getDiffResult().hunks).toBe(2);

    diff.dispose();
    mobileDiff.dispose();
  });

  it('synchronizes scrollTop and scrollLeft between original and modified panes', () => {
    const mount = createMount();
    mount.clientWidth = 960;
    const lines = Array.from({ length: 120 }, (_, i) => `const v_${i} = ${i};`).join('\n');

    const diff = new DiffEditorView(mount as unknown as HTMLElement, {
      originalText: lines,
      modifiedText: lines.replace('v_50 = 50', 'v_50 = 500')
    });

    const origScroll = diff.originalEditor.scrollContainer as unknown as MockElement;
    const modScroll = diff.modifiedEditor.scrollContainer as unknown as MockElement;

    origScroll.scrollTop = 420;
    origScroll.scrollLeft = 40;
    origScroll.dispatchEvent({ type: 'scroll' });

    expect(modScroll.scrollTop).toBe(420);
    expect(modScroll.scrollLeft).toBe(40);

    modScroll.scrollTop = 180;
    modScroll.dispatchEvent({ type: 'scroll' });
    expect(origScroll.scrollTop).toBe(180);

    diff.dispose();
  });

  it('navigates changes with nextChange/prevChange and reverts insert, delete, and modify hunks cleanly', () => {
    const mount = createMount();
    mount.clientWidth = 960;

    const original = ['line1', 'line2', 'line3', 'line4', 'line5'].join('\n');
    const modified = ['line1', 'line2_changed', 'inserted_line', 'line3', 'line5'].join('\n');

    const diff = new DiffEditorView(mount as unknown as HTMLElement, {
      originalText: original,
      modifiedText: modified
    });

    // Hunk 0: modify/insert at lines 2..3, Hunk 1: delete line4
    expect(diff.getChanges().length).toBe(2);

    const first = diff.nextChange();
    const second = diff.nextChange();
    const wrapped = diff.nextChange();
    const back = diff.prevChange();

    expect(first).toEqual(diff.getChanges()[0]);
    expect(second).toEqual(diff.getChanges()[1]);
    expect(wrapped).toEqual(diff.getChanges()[0]);
    expect(back).toEqual(diff.getChanges()[1]);

    // Revert both hunks back to original
    expect(diff.revertChange(1)).toBe(true);
    expect(diff.revertChange(0)).toBe(true);
    expect(diff.getModifiedText()).toBe(original);
    expect(diff.getDiffResult().hunks).toBe(0);

    diff.dispose();
  });

  it('toggles between side-by-side and inline mode cleanly via setRenderSideBySide', () => {
    const mount = createMount();
    mount.clientWidth = 960;

    const diff = new DiffEditorView(mount as unknown as HTMLElement, {
      originalText: 'alpha\nbeta',
      modifiedText: 'alpha\ngamma\ndelta'
    });

    expect(diff.isSideBySide()).toBe(true);
    diff.setRenderSideBySide(false);
    expect(diff.isSideBySide()).toBe(false);
    expect(diff.nextChange()).not.toBeNull();

    diff.setRenderSideBySide(true);
    expect(diff.isSideBySide()).toBe(true);

    diff.dispose();
  });
});
