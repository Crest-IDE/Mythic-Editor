import { describe, it, expect } from 'vitest';
import { ScrollbarState } from '@mythic/view/ScrollbarState';

// Ported from VS Code's scrollbarState.test.ts (MIT License), adapted to vitest.
// Constructor: (arrowSize, scrollbarSize, oppositeScrollbarSize, visibleSize, scrollSize, scrollPosition)
describe('ScrollbarState', () => {
  it('inflates slider size', () => {
    const actual = new ScrollbarState(0, 14, 0, 339, 42423, 32787);

    expect(actual.getArrowSize()).toBe(0);
    expect(actual.getScrollPosition()).toBe(32787);
    expect(actual.getRectangleLargeSize()).toBe(339);
    expect(actual.getRectangleSmallSize()).toBe(14);
    expect(actual.isNeeded()).toBe(true);
    // floor(339 * 339 / 42423) = 2, artificially inflated to the 20px minimum
    expect(actual.getSliderSize()).toBe(20);
    expect(actual.getSliderPosition()).toBe(249);

    expect(actual.getDesiredScrollPositionFromOffset(259)).toBe(32849);

    // 259 is greater than the slider position (249) so page down, 32787 + 339 = 33126
    expect(actual.getDesiredScrollPositionFromOffsetPaged(259)).toBe(33126);

    actual.setScrollPosition(32849);
    expect(actual.getArrowSize()).toBe(0);
    expect(actual.getScrollPosition()).toBe(32849);
    expect(actual.getRectangleLargeSize()).toBe(339);
    expect(actual.getRectangleSmallSize()).toBe(14);
    expect(actual.isNeeded()).toBe(true);
    expect(actual.getSliderSize()).toBe(20);
    expect(actual.getSliderPosition()).toBe(249);
  });

  it('inflates slider size with arrows', () => {
    const actual = new ScrollbarState(12, 14, 0, 339, 42423, 32787);

    expect(actual.getArrowSize()).toBe(12);
    expect(actual.getScrollPosition()).toBe(32787);
    expect(actual.getRectangleLargeSize()).toBe(339);
    expect(actual.getRectangleSmallSize()).toBe(14);
    expect(actual.isNeeded()).toBe(true);
    expect(actual.getSliderSize()).toBe(20);
    // representable = 339 - 2 * 12 = 315, slider can travel 315 - 20 = 295px
    expect(actual.getSliderPosition()).toBe(230);

    expect(actual.getDesiredScrollPositionFromOffset(240 + 12)).toBe(32811);

    // 240 + 12 = 252; greater than 230 so page down, 32787 + 339 = 33126
    expect(actual.getDesiredScrollPositionFromOffsetPaged(240 + 12)).toBe(33126);

    actual.setScrollPosition(32811);
    expect(actual.getArrowSize()).toBe(12);
    expect(actual.getScrollPosition()).toBe(32811);
    expect(actual.getRectangleLargeSize()).toBe(339);
    expect(actual.getRectangleSmallSize()).toBe(14);
    expect(actual.isNeeded()).toBe(true);
    expect(actual.getSliderSize()).toBe(20);
    expect(actual.getSliderPosition()).toBe(230);
  });

  it('is not needed when there is no scrollable overflow', () => {
    // scrollSize 0 (zero scroll), less than visible, and equal to visible
    for (const scrollSize of [0, 300, 600]) {
      const state = new ScrollbarState(0, 14, 0, 600, scrollSize, 0);

      expect(state.isNeeded()).toBe(false);
      expect(state.getRectangleLargeSize()).toBe(600);
      expect(state.getRectangleSmallSize()).toBe(14);
      // No slider needed: slider size falls back to the full representable track
      expect(state.getSliderSize()).toBe(600);
      expect(state.getSliderPosition()).toBe(0);
      // Desired positions always resolve to 0 when no slider is needed
      expect(state.getDesiredScrollPositionFromOffset(100)).toBe(0);
      expect(state.getDesiredScrollPositionFromOffsetPaged(100)).toBe(0);
      expect(state.getDesiredScrollPositionFromDelta(50)).toBe(0);
    }
  });

  it('maps top/middle/bottom scroll positions onto the slider track', () => {
    // visible 200, scroll 1000: sliderSize = floor(200 * 200 / 1000) = 40, ratio = (200 - 40) / 800 = 0.2
    const state = new ScrollbarState(0, 14, 0, 200, 1000, 0);
    expect(state.getSliderSize()).toBe(40);
    expect(state.getSliderPosition()).toBe(0);

    // Bottom boundary: max scrollPosition (1000 - 200) puts the slider flush with the track end
    state.setScrollPosition(800);
    expect(state.getSliderPosition()).toBe(160);

    state.setScrollPosition(400);
    expect(state.getSliderPosition()).toBe(80);
    // Dragging
    expect(state.getDesiredScrollPositionFromDelta(0)).toBe(400);
    expect(state.getDesiredScrollPositionFromDelta(-80)).toBe(0);
    expect(state.getDesiredScrollPositionFromDelta(80)).toBe(800);
    // Track click centers the slider on the offset: (100 - 40 / 2) / 0.2 = 400
    expect(state.getDesiredScrollPositionFromOffset(100)).toBe(400);
    // Paged track click: before the slider pages up, at/after it pages down (one visible page)
    expect(state.getDesiredScrollPositionFromOffsetPaged(10)).toBe(200);
    expect(state.getDesiredScrollPositionFromOffsetPaged(80)).toBe(600);
    expect(state.getDesiredScrollPositionFromOffsetPaged(150)).toBe(600);
  });

  it('does not clamp desired scroll positions (clamping is the caller\'s job)', () => {
    // In VS Code, Scrollable/ScrollState clamps the applied scroll position;
    // ScrollbarState itself returns the raw ratio-based value.
    const state = new ScrollbarState(0, 14, 0, 200, 1000, 400);

    // Above the maximum scroll position (800)
    expect(state.getDesiredScrollPositionFromDelta(1000)).toBe(5400);
    // Clicking above the slider start yields a negative position: (0 - 20) / 0.2 = -100
    expect(state.getDesiredScrollPositionFromOffset(0)).toBe(-100);
    // Paging up near the top crosses zero: at scrollPosition 100 the slider
    // sits at 20, so an offset of 0 pages up past the start: 100 - 200 = -100.
    // (At scrollPosition 0 an offset of 0 is NOT before the slider (0 < 0 is
    // false), so it pages down instead -- VS Code's strict `<` comparison.)
    state.setScrollPosition(100);
    expect(state.getDesiredScrollPositionFromOffsetPaged(0)).toBe(-100);
  });

  it('keeps the minimum slider size in a tiny viewport', () => {
    // visible 50, scroll 10000: raw slider would be floor(50 * 50 / 10000) = 0, inflated to 20
    const state = new ScrollbarState(0, 14, 0, 50, 10000, 0);
    expect(state.isNeeded()).toBe(true);
    expect(state.getSliderSize()).toBe(20);
    expect(state.getSliderPosition()).toBe(0);

    state.setScrollPosition(9950);
    expect(state.getSliderPosition()).toBe(30);
  });

  it('clamps the available track size when the opposite scrollbar exceeds the viewport', () => {
    // opposite (20) > visible (10): available = max(0, 10 - 20) = 0
    const state = new ScrollbarState(0, 14, 20, 10, 1000, 0);
    expect(state.getRectangleLargeSize()).toBe(0);
    expect(state.isNeeded()).toBe(true);
    // Slider still gets the 20px minimum even though the track is degenerate
    expect(state.getSliderSize()).toBe(20);
    // Position is 0 * (negative ratio) = -0 in VS Code too; `===` treats -0 as 0
    expect(state.getSliderPosition() === 0).toBe(true);
  });

  it('handles large content', () => {
    // visible 1000, scroll 1_000_000: raw slider = floor(1000 * 1000 / 1_000_000) = 1, inflated to 20
    const state = new ScrollbarState(0, 14, 0, 1000, 1000000, 500000);
    expect(state.isNeeded()).toBe(true);
    expect(state.getSliderSize()).toBe(20);
    // ratio = (1000 - 20) / 999000, position = round(500000 * ratio) = 490
    expect(state.getSliderPosition()).toBe(490);
    // Dragging the remaining 490px reaches exactly the maximum scroll position
    expect(state.getDesiredScrollPositionFromDelta(490)).toBe(999000);

    state.setScrollPosition(999000);
    expect(state.getSliderPosition()).toBe(980);
  });

  it('applies the opposite scrollbar size on the next refresh', () => {
    const state = new ScrollbarState(0, 14, 0, 200, 1000, 800);
    expect(state.getRectangleLargeSize()).toBe(200);

    // Matches VS Code: setOppositeScrollbarSize only stores the value;
    // computed values refresh on the next size/position change.
    state.setOppositeScrollbarSize(14);
    expect(state.getRectangleLargeSize()).toBe(200);

    state.setScrollPosition(799);
    // available = 200 - 14 = 186, sliderSize = floor(200 * 186 / 1000) = 37
    expect(state.getRectangleLargeSize()).toBe(186);
    expect(state.getSliderSize()).toBe(37);
    expect(state.getSliderPosition()).toBe(149);
  });

  it('reports whether setters changed the state and rounds inputs', () => {
    const state = new ScrollbarState(0, 14, 0, 200, 1000, 400);

    expect(state.setScrollPosition(400)).toBe(false);
    expect(state.setScrollPosition(400.6)).toBe(true);
    expect(state.getScrollPosition()).toBe(401);

    expect(state.setVisibleSize(200)).toBe(false);
    expect(state.setVisibleSize(400)).toBe(true);
    // visible 400, scroll 1000: sliderSize = floor(400 * 400 / 1000) = 160
    expect(state.getSliderSize()).toBe(160);

    expect(state.setScrollSize(1000)).toBe(false);
    expect(state.setScrollSize(2000)).toBe(true);
    expect(state.getSliderSize()).toBe(80);

    // setScrollbarSize only affects the rectangle's small size, not computed slider geometry
    state.setScrollbarSize(20);
    expect(state.getRectangleSmallSize()).toBe(20);
    expect(state.getSliderSize()).toBe(80);
  });

  it('clones state independently', () => {
    const state = new ScrollbarState(12, 14, 0, 339, 42423, 32787);
    const clone = state.clone();

    expect(clone.getArrowSize()).toBe(12);
    expect(clone.getRectangleSmallSize()).toBe(14);
    expect(clone.getRectangleLargeSize()).toBe(339);
    expect(clone.getScrollPosition()).toBe(32787);
    expect(clone.getSliderSize()).toBe(20);
    expect(clone.getSliderPosition()).toBe(230);

    state.setScrollPosition(32811);
    expect(clone.getScrollPosition()).toBe(32787);
    expect(clone.getSliderPosition()).toBe(230);

    clone.setScrollPosition(0);
    expect(clone.getSliderPosition()).toBe(0);
    expect(state.getSliderPosition()).toBe(230);
  });
});
