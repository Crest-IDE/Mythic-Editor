import { beforeEach, describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { EditorView } from '../../src/view/EditorView';
import { ViewScrollbar } from '../../src/view/ViewScrollbar';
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

describe('EditorView ViewScrollbar integration', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    const env = setupMockDom({ width: 800, height: 600 });
    mount = env.createMount() as unknown as HTMLElement;
  });

  function createEditor(): EditorView {
    const buffer = new PieceTreeTextBuffer('one\ntwo\nthree', '\n');
    return new EditorView(mount, buffer);
  }

  function nativeContainer(editor: EditorView): MockElement {
    return editor.scrollContainer as unknown as MockElement;
  }

  it('mounts the scrollbar overlay in the editor root', () => {
    const editor = createEditor();

    expect(editor.scrollbar).toBeInstanceOf(ViewScrollbar);
    expect(editor.scrollbar.element.className).toBe('mythic-scrollbars');
    expect(editor.scrollbar.element.parentNode).toBe(editor.rootElement as unknown as MockElement);
    expect((editor.rootElement as unknown as MockElement).childNodes).toContain(
      editor.scrollbar.element as any
    );
    expect(editor.rootElement.childNodes).toContain(editor.scrollContainer);

    editor.dispose();
  });

  it('syncs slider geometry and visibility on native scroll', () => {
    const editor = createEditor();
    const sc = nativeContainer(editor);

    // Native container is 800x600 (mock client size); pretend content overflows.
    sc.scrollHeight = 1000;
    sc.scrollWidth = 1600;
    editor.layout();

    // Vertical: slider = floor(600 * 600 / 1000) = 360.
    expect(editor.scrollbar.verticalSlider.style.height).toBe('360px');
    // Horizontal: track = 800 - 14 (opposite) = 786; slider = floor(800 * 786 / 1600) = 393.
    expect(editor.scrollbar.horizontalSlider.style.width).toBe('393px');

    sc.scrollTop = 200;
    sc.scrollLeft = 200;
    sc.dispatchEvent({ type: 'scroll' });

    // Vertical ratio 0.6 -> 200 * 0.6 = 120; horizontal ratio 393/800 -> 98.
    expect(editor.scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 120px, 0px)');
    expect(editor.scrollbar.horizontalSlider.style.transform).toBe('translate3d(98px, 0px, 0px)');
    expect(editor.scrollbar.verticalTrack.classList.contains('visible')).toBe(true);
    expect(editor.scrollbar.horizontalTrack.classList.contains('visible')).toBe(true);

    editor.dispose();
  });

  it('dragging a slider writes back to the native scroll container', () => {
    const editor = createEditor();
    const sc = nativeContainer(editor);

    sc.scrollHeight = 1000;
    sc.scrollWidth = 1600;
    editor.layout();

    const slider = editor.scrollbar.verticalSlider as any;
    slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 7, clientY: 100 }));
    // Delta 60px at ratio 0.6 -> 100px of native scroll.
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, clientY: 160 }));

    expect(editor.scrollContainer.scrollTop).toBe(100);
    expect((editor as unknown as { viewport: { scrollTop: number } }).viewport.scrollTop).toBe(100);
    expect(editor.scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 60px, 0px)');

    slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 7, clientY: 160 }));
    editor.dispose();
  });

  it('syncs dimensions on layout() changes', () => {
    const editor = createEditor();
    const sc = nativeContainer(editor);

    sc.scrollHeight = 1000;
    sc.clientHeight = 300;
    editor.layout();

    // Track spans the (new) native viewport height; slider = floor(300 * 300 / 1000) = 90.
    expect(editor.scrollbar.verticalTrack.style.height).toBe('300px');
    expect(editor.scrollbar.verticalSlider.style.height).toBe('90px');

    sc.clientHeight = 600;
    editor.layout();
    expect(editor.scrollbar.verticalTrack.style.height).toBe('600px');

    editor.dispose();
  });

  it('dispose() disposes the scrollbar and detaches it from the root', () => {
    const editor = createEditor();
    const sc = nativeContainer(editor);

    sc.scrollHeight = 1000;
    editor.layout();

    editor.dispose();
    expect(editor.scrollbar.element.parentNode).toBeNull();
    expect((editor.rootElement as unknown as MockElement).childNodes).not.toContain(
      editor.scrollbar.element as any
    );

    // Later native scrolls no longer move the (disposed) overlay.
    const transform = editor.scrollbar.verticalSlider.style.transform;
    sc.scrollTop = 400;
    sc.dispatchEvent({ type: 'scroll' });
    expect(editor.scrollbar.verticalSlider.style.transform).toBe(transform);

    expect(() => editor.dispose()).not.toThrow();
  });
});
