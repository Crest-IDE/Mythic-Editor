import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DiffEditorView } from '@mythic/view/DiffEditorView';
import type { EditorView } from '@mythic/view/EditorView';
import { setupMockDom, MockElement } from '../helpers/mockDom';

function pointerEvent(type: string, props: Record<string, unknown> = {}): any {
  return {
    type,
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault: () => {},
    stopPropagation: () => {},
    ...props,
  };
}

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

  it('dispose() disposes both side-by-side pane scrollbars and is idempotent', () => {
    const mount = createMount();
    mount.clientWidth = 960;

    const diff = new DiffEditorView(mount as unknown as HTMLElement, {
      originalText: 'a\nb\nc',
      modifiedText: 'a\nB\nc'
    });

    // Each pane owns an independent scrollbar instance mounted in its editor root.
    expect(diff.originalEditor.scrollbar).not.toBe(diff.modifiedEditor.scrollbar);
    expect(diff.originalEditor.scrollbar.element.parentNode).not.toBeNull();
    expect(diff.modifiedEditor.scrollbar.element.parentNode).not.toBeNull();

    const origElement = diff.originalEditor.scrollbar.element;
    const modElement = diff.modifiedEditor.scrollbar.element;

    diff.dispose();
    expect(origElement.parentNode).toBeNull();
    expect(modElement.parentNode).toBeNull();

    // Disposal is idempotent: a second dispose() is safe.
    expect(() => diff.dispose()).not.toThrow();
    expect(origElement.parentNode).toBeNull();
    expect(modElement.parentNode).toBeNull();
  });

  it('dispose() disposes the inline editor scrollbar when it exists', () => {
    const mount = createMount();
    mount.clientWidth = 412;

    const diff = new DiffEditorView(mount as unknown as HTMLElement, {
      originalText: 'line1\nline2\nline3',
      modifiedText: 'line1\nline2_mod\nline3\nline4'
    });
    expect(diff.isSideBySide()).toBe(false);

    const inlineEditor = (diff as unknown as { inlineEditor: EditorView | null }).inlineEditor;
    expect(inlineEditor).not.toBeNull();
    const inlineElement = inlineEditor!.scrollbar.element;
    expect(inlineElement.parentNode).not.toBeNull();

    diff.dispose();
    expect(inlineElement.parentNode).toBeNull();
    expect(() => diff.dispose()).not.toThrow();
  });

  it('dispose() clears pane scrollbar hide timers and listeners', () => {
    vi.useFakeTimers();
    try {
      const mount = createMount();
      mount.clientWidth = 960;
      const lines = Array.from({ length: 120 }, (_, i) => `const v_${i} = ${i};`).join('\n');

      const diff = new DiffEditorView(mount as unknown as HTMLElement, {
        originalText: lines,
        modifiedText: lines
      });

      const orig = diff.originalEditor;
      const sc = orig.scrollContainer as unknown as MockElement;
      sc.scrollHeight = 1000;
      orig.layout();

      // Native scroll reveals the original pane scrollbar and schedules its auto-hide timer.
      sc.scrollTop = 200;
      sc.dispatchEvent({ type: 'scroll' });
      expect(orig.scrollbar.verticalTrack.classList.contains('visible')).toBe(true);

      diff.dispose();
      expect(orig.scrollbar.element.parentNode).toBeNull();

      // The pending hide timer was cleared: advancing time must not fade the track out.
      vi.advanceTimersByTime(5000);
      expect(orig.scrollbar.verticalTrack.classList.contains('visible')).toBe(true);

      // Slider listeners are gone: pressing/dragging the slider cannot scroll the container.
      const slider = orig.scrollbar.verticalSlider as any;
      slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 3, clientY: 0 }));
      slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 3, clientY: 100 }));
      expect(sc.scrollTop).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
