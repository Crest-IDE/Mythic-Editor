import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ViewScrollbar, IScrollbarHost, IScrollbarHostDimensions, IScrollbarHostPosition } from '@mythic/view/ViewScrollbar';
import { setupMockDom } from '../helpers/mockDom';

class FakeHost implements IScrollbarHost {
  dimensions: IScrollbarHostDimensions = {
    viewportWidth: 400,
    viewportHeight: 200,
    scrollWidth: 1000,
    scrollHeight: 1000,
  };
  position: IScrollbarHostPosition = { scrollTop: 0, scrollLeft: 0 };
  setCalls: Partial<IScrollbarHostPosition>[] = [];

  getDimensions(): IScrollbarHostDimensions {
    return { ...this.dimensions };
  }

  getPosition(): IScrollbarHostPosition {
    return { ...this.position };
  }

  setPosition(position: Partial<IScrollbarHostPosition>): void {
    this.setCalls.push({ ...position });
    // Emulate the native container, which clamps to the valid scroll range
    if (position.scrollTop !== undefined) {
      const max = Math.max(0, this.dimensions.scrollHeight - this.dimensions.viewportHeight);
      this.position.scrollTop = Math.min(Math.max(0, position.scrollTop), max);
    }
    if (position.scrollLeft !== undefined) {
      const max = Math.max(0, this.dimensions.scrollWidth - this.dimensions.viewportWidth);
      this.position.scrollLeft = Math.min(Math.max(0, position.scrollLeft), max);
    }
  }
}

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

describe('ViewScrollbar', () => {
  beforeEach(() => {
    setupMockDom({ width: 800, height: 600 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates vertical and horizontal tracks/sliders with VS Code default sizes', () => {
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host);

    expect(scrollbar.element.className).toBe('mythic-scrollbars');
    expect(scrollbar.element.childNodes).toContain(scrollbar.verticalTrack);
    expect(scrollbar.element.childNodes).toContain(scrollbar.horizontalTrack);
    expect(scrollbar.verticalTrack.childNodes).toContain(scrollbar.verticalSlider);
    expect(scrollbar.verticalTrack.classList.contains('mythic-scrollbar-vertical')).toBe(true);
    expect(scrollbar.horizontalTrack.classList.contains('mythic-scrollbar-horizontal')).toBe(true);
    expect(scrollbar.verticalSlider.classList.contains('mythic-scrollbar-slider')).toBe(true);

    // Vertical: track 14px wide over the 200px viewport height;
    // slider = floor(200 * 200 / 1000) = 40px at position 0
    expect(scrollbar.verticalTrack.style.width).toBe('14px');
    expect(scrollbar.verticalTrack.style.height).toBe('200px');
    expect(scrollbar.verticalSlider.style.width).toBe('14px');
    expect(scrollbar.verticalSlider.style.height).toBe('40px');
    expect(scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 0px, 0px)');

    // Horizontal: opposite scrollbar is the vertical track (14px);
    // track = 400 - 14 = 386px, slider = floor(400 * 386 / 1000) = 154px, height 12px
    expect(scrollbar.horizontalTrack.style.width).toBe('386px');
    expect(scrollbar.horizontalTrack.style.height).toBe('12px');
    expect(scrollbar.horizontalSlider.style.height).toBe('12px');
    expect(scrollbar.horizontalSlider.style.width).toBe('154px');
    expect(scrollbar.horizontalSlider.style.transform).toBe('translate3d(0px, 0px, 0px)');

    // Auto mode starts invisible until hover/scroll/drag
    expect(scrollbar.verticalTrack.classList.contains('invisible')).toBe(true);
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(false);
    expect(scrollbar.verticalTrack.style.pointerEvents).toBe('none');
  });

  it('centers a slider that is thinner than its track', () => {
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host, { verticalSliderSize: 6, horizontalSliderSize: 4 });

    expect(scrollbar.verticalSlider.style.width).toBe('6px');
    expect(scrollbar.verticalSlider.style.left).toBe('4px');
    expect(scrollbar.horizontalSlider.style.height).toBe('4px');
    expect(scrollbar.horizontalSlider.style.top).toBe('4px');
  });

  it('follows host scroll position on update() and reveals that axis in auto mode', () => {
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host);

    host.position.scrollTop = 400;
    scrollbar.update();

    // ratio = (200 - 40) / 800 = 0.2, position = 400 * 0.2 = 80
    expect(scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 80px, 0px)');
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);
    // The unscrolled axis stays hidden
    expect(scrollbar.horizontalTrack.classList.contains('visible')).toBe(false);
  });

  it('visible mode shows only when needed; hidden mode never shows', () => {
    const host = new FakeHost();
    const visible = new ViewScrollbar(host, { vertical: 'visible', horizontal: 'visible' });
    expect(visible.verticalTrack.classList.contains('visible')).toBe(true);
    expect(visible.horizontalTrack.classList.contains('visible')).toBe(true);

    // Content fits the viewport: nothing is needed, even in visible mode
    host.dimensions.scrollHeight = 200;
    host.dimensions.scrollWidth = 400;
    visible.update();
    expect(visible.verticalTrack.classList.contains('invisible')).toBe(true);
    expect(visible.horizontalTrack.classList.contains('invisible')).toBe(true);

    // Hidden vertical: zero thickness, and the horizontal track gets the corner (opposite = 0)
    host.dimensions.scrollHeight = 1000;
    host.dimensions.scrollWidth = 1000;
    const hiddenVertical = new ViewScrollbar(host, { vertical: 'hidden' });
    expect(hiddenVertical.verticalTrack.style.width).toBe('0px');
    expect(hiddenVertical.verticalTrack.classList.contains('invisible')).toBe(true);
    expect(hiddenVertical.horizontalTrack.style.width).toBe('400px');
  });

  it('drags the vertical slider with clamping and pointerId matching', () => {
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host);
    const slider = scrollbar.verticalSlider as any;

    slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 7, clientY: 100 }));
    expect(slider.classList.contains('active')).toBe(true);
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);

    // delta 80px / ratio 0.2 = 400px of scroll
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, clientY: 180 }));
    expect(host.position.scrollTop).toBe(400);
    expect(scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 80px, 0px)');

    // Other pointers are ignored
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 99, clientY: 0 }));
    expect(host.position.scrollTop).toBe(400);

    // Dragging far past the end clamps to the maximum (1000 - 200)
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, clientY: 10000 }));
    expect(host.position.scrollTop).toBe(800);
    expect(host.setCalls.every((c) => c.scrollTop === undefined || (c.scrollTop >= 0 && c.scrollTop <= 800))).toBe(true);

    slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 7, clientY: 10000 }));
    expect(slider.classList.contains('active')).toBe(false);

    // Moves after pointerup do nothing (drag listeners removed)
    const calls = host.setCalls.length;
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 7, clientY: 0 }));
    expect(host.setCalls.length).toBe(calls);
  });

  it('track click jumps (centered) and continues into a drag', () => {
    const host = new FakeHost();
    host.position.scrollTop = 400;
    const scrollbar = new ViewScrollbar(host);
    const track = scrollbar.verticalTrack as any;

    // Slider is 40px at position 80; clicking at offset 150 centers it there: (150 - 20) / 0.2 = 650
    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 3, clientY: 150, offsetY: 150 }));
    expect(host.position.scrollTop).toBe(650);

    // Continuing the drag from the click point: delta 20px = 100px of scroll
    track.dispatchEvent(pointerEvent('pointermove', { pointerId: 3, clientY: 170, offsetY: 170 }));
    expect(host.position.scrollTop).toBe(750);

    track.dispatchEvent(pointerEvent('pointerup', { pointerId: 3, clientY: 170 }));
    expect(scrollbar.verticalSlider.classList.contains('active')).toBe(false);
  });

  it('track click pages when scrollByPage is enabled', () => {
    const host = new FakeHost();
    host.position.scrollTop = 400;
    const scrollbar = new ViewScrollbar(host, { scrollByPage: true });
    const track = scrollbar.verticalTrack as any;

    // Slider at 80; offset 10 is before it: page up by one viewport (200)
    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, offsetY: 10, clientY: 10 }));
    expect(host.position.scrollTop).toBe(200);
    track.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));

    // Slider now at 40; offset 150 is after it: page down
    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, offsetY: 150, clientY: 150 }));
    expect(host.position.scrollTop).toBe(400);
    track.dispatchEvent(pointerEvent('pointerup', { pointerId: 1 }));
  });

  it('drags and track-clicks the horizontal slider', () => {
    const host = new FakeHost();
    // Vertical hidden gives clean horizontal geometry: track 400, slider 160, ratio 0.4
    const scrollbar = new ViewScrollbar(host, { vertical: 'hidden' });
    const slider = scrollbar.horizontalSlider as any;
    const track = scrollbar.horizontalTrack as any;

    slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 5, clientX: 10 }));
    // delta 80px / ratio 0.4 = 200px of scroll
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 5, clientX: 90 }));
    expect(host.position.scrollLeft).toBe(200);
    expect(scrollbar.horizontalSlider.style.transform).toBe('translate3d(80px, 0px, 0px)');
    slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 5, clientX: 90 }));

    host.position.scrollLeft = 0;
    scrollbar.update();
    // Track click at offset 100 centers the 160px slider: (100 - 80) / 0.4 = 50
    track.dispatchEvent(pointerEvent('pointerdown', { pointerId: 5, clientX: 100, offsetX: 100 }));
    expect(host.position.scrollLeft).toBe(50);
    track.dispatchEvent(pointerEvent('pointerup', { pointerId: 5, clientX: 100 }));
  });

  it('auto visibility: reveals on scroll/hover/drag and fades after the hide timeout', () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host, { hideTimeout: 500 });
    const track = scrollbar.verticalTrack as any;
    const slider = scrollbar.verticalSlider as any;

    host.position.scrollTop = 400;
    scrollbar.update();
    expect(track.classList.contains('visible')).toBe(true);
    vi.advanceTimersByTime(499);
    expect(track.classList.contains('visible')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(track.classList.contains('invisible')).toBe(true);
    expect(track.classList.contains('fade')).toBe(true);

    // Hover reveals and holds; leaving schedules the fade again
    track.dispatchEvent(pointerEvent('pointerenter'));
    expect(track.classList.contains('visible')).toBe(true);
    expect(track.classList.contains('fade')).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(track.classList.contains('visible')).toBe(true);
    track.dispatchEvent(pointerEvent('pointerleave'));
    vi.advanceTimersByTime(500);
    expect(track.classList.contains('invisible')).toBe(true);

    // Dragging holds visibility; releasing schedules the fade
    slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, clientY: 80 }));
    vi.advanceTimersByTime(5000);
    expect(track.classList.contains('visible')).toBe(true);
    slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 2, clientY: 80 }));
    vi.advanceTimersByTime(500);
    expect(track.classList.contains('invisible')).toBe(true);
  });

  it('updateOptions applies size and visibility mode changes immediately', () => {
    const host = new FakeHost();
    host.position.scrollTop = 400;
    const scrollbar = new ViewScrollbar(host);

    scrollbar.updateOptions({ verticalScrollbarSize: 20 });
    expect(scrollbar.verticalTrack.style.width).toBe('20px');
    // Changing the scrollbar size resizes the slider thickness with it
    expect(scrollbar.verticalSlider.style.width).toBe('20px');
    expect(scrollbar.verticalSlider.style.left).toBe('0px');

    scrollbar.updateOptions({ verticalSliderSize: 6 });
    expect(scrollbar.verticalSlider.style.width).toBe('6px');
    expect(scrollbar.verticalSlider.style.left).toBe('7px');

    scrollbar.updateOptions({ vertical: 'hidden' });
    expect(scrollbar.verticalTrack.style.width).toBe('0px');
    expect(scrollbar.verticalTrack.classList.contains('invisible')).toBe(true);

    scrollbar.updateOptions({ vertical: 'visible' });
    expect(scrollbar.verticalTrack.style.width).toBe('20px');
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);
  });

  it('regression: verticalScrollbarSize change resizes the vertical slider immediately', () => {
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host, { vertical: 'visible', horizontal: 'visible' });
    expect(scrollbar.verticalTrack.style.width).toBe('14px');
    expect(scrollbar.verticalSlider.style.width).toBe('14px');
    expect(scrollbar.horizontalTrack.style.width).toBe('386px');

    scrollbar.updateOptions({ verticalScrollbarSize: 20 });
    expect(scrollbar.verticalTrack.style.width).toBe('20px');
    // Slider thickness follows the track size right away, staying centered
    expect(scrollbar.verticalSlider.style.width).toBe('20px');
    expect(scrollbar.verticalSlider.style.left).toBe('0px');
    // Slider length and position are geometry, unaffected by thickness
    expect(scrollbar.verticalSlider.style.height).toBe('40px');
    expect(scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 0px, 0px)');
    // The horizontal track's opposite size tracks the vertical size (corner)
    expect(scrollbar.horizontalTrack.style.width).toBe('380px');
    // Visibility is preserved across the resize
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);

    // An explicit slider size in the same call wins over the sync
    scrollbar.updateOptions({ verticalScrollbarSize: 24, verticalSliderSize: 6 });
    expect(scrollbar.verticalTrack.style.width).toBe('24px');
    expect(scrollbar.verticalSlider.style.width).toBe('6px');
    expect(scrollbar.verticalSlider.style.left).toBe('9px');

    // A later scrollbar-size-only change re-syncs the slider thickness
    scrollbar.updateOptions({ verticalScrollbarSize: 10 });
    expect(scrollbar.verticalSlider.style.width).toBe('10px');
    expect(scrollbar.verticalSlider.style.left).toBe('0px');

    // Dragging still works after the resizes (slider 40px, ratio 0.2)
    const slider = scrollbar.verticalSlider as any;
    slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 4, clientY: 100 }));
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 4, clientY: 180 }));
    expect(host.position.scrollTop).toBe(400);
    expect(scrollbar.verticalSlider.style.transform).toBe('translate3d(0px, 80px, 0px)');
    slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 4, clientY: 180 }));
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);
  });

  it('regression: horizontalScrollbarSize change resizes the horizontal slider immediately', () => {
    const host = new FakeHost();
    // Vertical hidden gives clean horizontal geometry: track 400, slider 160, ratio 0.4
    const scrollbar = new ViewScrollbar(host, { vertical: 'hidden', horizontal: 'visible' });
    expect(scrollbar.horizontalTrack.style.height).toBe('12px');
    expect(scrollbar.horizontalSlider.style.height).toBe('12px');
    expect(scrollbar.horizontalSlider.style.top).toBe('0px');

    scrollbar.updateOptions({ horizontalScrollbarSize: 18 });
    expect(scrollbar.horizontalTrack.style.height).toBe('18px');
    // Slider thickness follows the track size right away, staying centered
    expect(scrollbar.horizontalSlider.style.height).toBe('18px');
    expect(scrollbar.horizontalSlider.style.top).toBe('0px');
    // Slider length and position are geometry, unaffected by thickness
    expect(scrollbar.horizontalSlider.style.width).toBe('160px');
    expect(scrollbar.horizontalSlider.style.transform).toBe('translate3d(0px, 0px, 0px)');
    // Visibility is preserved across the resize
    expect(scrollbar.horizontalTrack.classList.contains('visible')).toBe(true);

    // An explicit slider size in the same call wins over the sync
    scrollbar.updateOptions({ horizontalScrollbarSize: 20, horizontalSliderSize: 4 });
    expect(scrollbar.horizontalTrack.style.height).toBe('20px');
    expect(scrollbar.horizontalSlider.style.height).toBe('4px');
    expect(scrollbar.horizontalSlider.style.top).toBe('8px');

    // A later scrollbar-size-only change re-syncs the slider thickness
    scrollbar.updateOptions({ horizontalScrollbarSize: 12 });
    expect(scrollbar.horizontalSlider.style.height).toBe('12px');
    expect(scrollbar.horizontalSlider.style.top).toBe('0px');

    // Dragging still works after the resizes (delta 80px / ratio 0.4 = 200px)
    const slider = scrollbar.horizontalSlider as any;
    slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 6, clientX: 10 }));
    slider.dispatchEvent(pointerEvent('pointermove', { pointerId: 6, clientX: 90 }));
    expect(host.position.scrollLeft).toBe(200);
    expect(scrollbar.horizontalSlider.style.transform).toBe('translate3d(80px, 0px, 0px)');
    slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 6, clientX: 90 }));
    expect(scrollbar.horizontalTrack.classList.contains('visible')).toBe(true);
  });

  it('ignores non-left-button presses and drags on unneeded axes', () => {
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host);
    const slider = scrollbar.verticalSlider as any;

    slider.dispatchEvent(pointerEvent('pointerdown', { button: 2, clientY: 10 }));
    expect(slider.classList.contains('active')).toBe(false);
    expect(host.setCalls.length).toBe(0);

    // Nothing to scroll: slider press is a no-op
    host.dimensions.scrollHeight = 200;
    scrollbar.update();
    slider.dispatchEvent(pointerEvent('pointerdown', { clientY: 10 }));
    expect(slider.classList.contains('active')).toBe(false);
    expect(host.setCalls.length).toBe(0);
  });

  it('dispose removes DOM, listeners and timers, and is idempotent', () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const scrollbar = new ViewScrollbar(host);
    const mount = document.createElement('div') as any;
    mount.appendChild(scrollbar.element);
    expect(mount.childNodes).toContain(scrollbar.element);

    host.position.scrollTop = 400;
    scrollbar.update();
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);

    scrollbar.dispose();
    expect(scrollbar.element.parentNode).toBeNull();
    expect(mount.childNodes).not.toContain(scrollbar.element);

    // Pending hide timer was cleared; advancing time changes nothing
    vi.advanceTimersByTime(5000);
    expect(scrollbar.verticalTrack.classList.contains('visible')).toBe(true);

    // Listeners are gone: pressing the slider no longer reaches the host
    const calls = host.setCalls.length;
    (scrollbar.verticalSlider as any).dispatchEvent(pointerEvent('pointerdown', { clientY: 80 }));
    expect(host.setCalls.length).toBe(calls);

    // update() after dispose is a no-op, and disposing twice is safe
    const transform = scrollbar.verticalSlider.style.transform;
    host.position.scrollTop = 0;
    scrollbar.update();
    expect(scrollbar.verticalSlider.style.transform).toBe(transform);
    expect(() => scrollbar.dispose()).not.toThrow();
  });
});
