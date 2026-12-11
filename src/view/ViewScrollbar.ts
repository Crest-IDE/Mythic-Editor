/**
 * Mythic Editor - View Scrollbar
 *
 * Lightweight DOM scrollbar overlay (vertical + horizontal tracks with
 * draggable sliders), modelled on VS Code's scrollbar parts but deliberately
 * NOT a port of its framework:
 * - vs/base/browser/ui/scrollbar/scrollableElement.ts (reveal/hide timing)
 * - vs/base/browser/ui/scrollbar/abstractScrollbar.ts (drag & track click)
 * - vs/base/browser/ui/scrollbar/scrollbarVisibilityController.ts (visibility)
 *
 * Geometry is delegated to ScrollbarState (see ./ScrollbarState). This
 * component is host-driven and standalone: it owns no scrolling of its own.
 * The host supplies dimensions/position and applies desired positions,
 * which keeps native scrolling (touch, wheel, IME) untouched. Wiring to
 * EditorView happens in a later commit; until then this file is not yet
 * referenced by the editor.
 *
 * Lifecycle follows existing Mythic view components: listeners are tracked
 * in a DisposableStore, drag sessions attach pointermove/pointerup to the
 * drag element (pointer capture retargets them there in browsers, guarded
 * like TouchSelectionController) and are removed when the drag ends, and
 * dispose() clears timers/listeners and removes the element from its parent.
 */

import { DisposableStore, IDisposable, toDisposable } from '../core/suggest/CancellationToken';
import { ScrollbarState } from './ScrollbarState';

export type ScrollbarVisibilityMode = 'auto' | 'visible' | 'hidden';

export interface IScrollbarOptions {
  /** Defaults to 'auto' (visible on hover/scroll/drag, VS Code default). */
  vertical?: ScrollbarVisibilityMode;
  /** Defaults to 'auto'. */
  horizontal?: ScrollbarVisibilityMode;
  /** Track width for the vertical scrollbar. VS Code editor default: 14. */
  verticalScrollbarSize?: number;
  /** Track height for the horizontal scrollbar. VS Code editor default: 12. */
  horizontalScrollbarSize?: number;
  /** Slider thickness; defaults to the corresponding scrollbar size. */
  verticalSliderSize?: number;
  /** Slider thickness; defaults to the corresponding scrollbar size. */
  horizontalSliderSize?: number;
  /** Track clicks page instead of jumping. VS Code editor default: false. */
  scrollByPage?: boolean;
  /** Auto mode: delay before a revealed scrollbar fades out. Default: 500. */
  hideTimeout?: number;
}

export interface IScrollbarHostDimensions {
  viewportWidth: number;
  viewportHeight: number;
  scrollWidth: number;
  scrollHeight: number;
}

export interface IScrollbarHostPosition {
  scrollTop: number;
  scrollLeft: number;
}

export interface IScrollbarHost {
  getDimensions(): IScrollbarHostDimensions;
  getPosition(): IScrollbarHostPosition;
  setPosition(position: Partial<IScrollbarHostPosition>): void;
}

type ScrollbarAxis = 'vertical' | 'horizontal';

interface IResolvedScrollbarOptions {
  vertical: ScrollbarVisibilityMode;
  horizontal: ScrollbarVisibilityMode;
  verticalScrollbarSize: number;
  verticalSliderSize: number;
  horizontalScrollbarSize: number;
  horizontalSliderSize: number;
  scrollByPage: boolean;
  hideTimeout: number;
}

interface IAxisVisibility {
  hovered: boolean;
  revealed: boolean;
  fadeOnHide: boolean;
  isVisible: boolean;
  hideTimer: ReturnType<typeof setTimeout> | null;
}

interface IActiveDrag {
  axis: ScrollbarAxis;
  pointerId: number | undefined;
  initialPointer: number;
  initialState: ScrollbarState;
  element: HTMLElement;
  onMove: (e: PointerEvent) => void;
  onUp: (e: PointerEvent) => void;
}

const DEFAULT_HIDE_TIMEOUT = 500;

export class ViewScrollbar implements IDisposable {
  /** Overlay root; append to a positioned ancestor (the editor root). */
  readonly element: HTMLElement;
  readonly verticalTrack: HTMLElement;
  readonly verticalSlider: HTMLElement;
  readonly horizontalTrack: HTMLElement;
  readonly horizontalSlider: HTMLElement;

  private readonly _host: IScrollbarHost;
  private readonly _options: IResolvedScrollbarOptions;
  private readonly _disposables = new DisposableStore();
  private _isDisposed = false;

  private _verticalState: ScrollbarState;
  private _horizontalState: ScrollbarState;
  private readonly _verticalVisibility: IAxisVisibility = { hovered: false, revealed: false, fadeOnHide: false, isVisible: false, hideTimer: null };
  private readonly _horizontalVisibility: IAxisVisibility = { hovered: false, revealed: false, fadeOnHide: false, isVisible: false, hideTimer: null };
  private _activeDrag: IActiveDrag | null = null;

  constructor(host: IScrollbarHost, options: IScrollbarOptions = {}) {
    this._host = host;
    this._options = {
      vertical: options.vertical ?? 'auto',
      horizontal: options.horizontal ?? 'auto',
      verticalScrollbarSize: options.verticalScrollbarSize ?? 14,
      horizontalScrollbarSize: options.horizontalScrollbarSize ?? 12,
      verticalSliderSize: options.verticalSliderSize ?? (options.verticalScrollbarSize ?? 14),
      horizontalSliderSize: options.horizontalSliderSize ?? (options.horizontalScrollbarSize ?? 12),
      scrollByPage: options.scrollByPage ?? false,
      hideTimeout: options.hideTimeout ?? DEFAULT_HIDE_TIMEOUT,
    };

    this.element = document.createElement('div');
    this.element.className = 'mythic-scrollbars';
    this.element.style.position = 'absolute';
    this.element.style.top = '0px';
    this.element.style.left = '0px';
    this.element.style.width = '100%';
    this.element.style.height = '100%';
    this.element.style.pointerEvents = 'none';

    this.verticalTrack = this._createTrack('vertical');
    this.verticalSlider = this._createSlider('vertical');
    this.verticalTrack.appendChild(this.verticalSlider);
    this.horizontalTrack = this._createTrack('horizontal');
    this.horizontalSlider = this._createSlider('horizontal');
    this.horizontalTrack.appendChild(this.horizontalSlider);
    this.element.appendChild(this.verticalTrack);
    this.element.appendChild(this.horizontalTrack);

    const dims = this._host.getDimensions();
    const pos = this._host.getPosition();
    this._verticalState = this._createVerticalState(dims, pos);
    this._horizontalState = this._createHorizontalState(dims, pos);

    this._bindEvents();
    this._render();
  }

  getOptions(): IScrollbarOptions {
    return { ...this._options };
  }

  updateOptions(options: IScrollbarOptions): void {
    if (this._isDisposed) {
      return;
    }
    if (options.vertical !== undefined) this._options.vertical = options.vertical;
    if (options.horizontal !== undefined) this._options.horizontal = options.horizontal;
    // Changing a scrollbar size also resizes its slider immediately, mirroring
    // VS Code's AbstractScrollbar.updateScrollbarSize (_updateScrollbarSize sets
    // the slider's width/height). An explicit slider size in the same call wins.
    if (options.verticalScrollbarSize !== undefined) {
      this._options.verticalScrollbarSize = options.verticalScrollbarSize;
      this._options.verticalSliderSize = options.verticalScrollbarSize;
    }
    if (options.horizontalScrollbarSize !== undefined) {
      this._options.horizontalScrollbarSize = options.horizontalScrollbarSize;
      this._options.horizontalSliderSize = options.horizontalScrollbarSize;
    }
    if (options.verticalSliderSize !== undefined) this._options.verticalSliderSize = options.verticalSliderSize;
    if (options.horizontalSliderSize !== undefined) this._options.horizontalSliderSize = options.horizontalSliderSize;
    if (options.scrollByPage !== undefined) this._options.scrollByPage = options.scrollByPage;
    if (options.hideTimeout !== undefined) this._options.hideTimeout = options.hideTimeout;

    // Recreate states so size/mode changes apply immediately (VS Code only
    // stores opposite-scrollbar size and applies it on the next refresh).
    this._clearHideTimer(this._verticalVisibility);
    this._clearHideTimer(this._horizontalVisibility);
    this._verticalVisibility.revealed = false;
    this._horizontalVisibility.revealed = false;
    const dims = this._host.getDimensions();
    const pos = this._host.getPosition();
    this._verticalState = this._createVerticalState(dims, pos);
    this._horizontalState = this._createHorizontalState(dims, pos);
    this._render();
  }

  /**
   * Pull the latest dimensions/position from the host and re-render.
   * A changed scroll position reveals the affected axis in auto mode,
   * mirroring VS Code's AbstractScrollableElement._onDidScroll.
   */
  update(): void {
    if (this._isDisposed) {
      return;
    }
    const dims = this._host.getDimensions();
    const pos = this._host.getPosition();

    const verticalPositionChanged = this._verticalState.setScrollPosition(pos.scrollTop);
    const horizontalPositionChanged = this._horizontalState.setScrollPosition(pos.scrollLeft);
    this._verticalState.setVisibleSize(dims.viewportHeight);
    this._verticalState.setScrollSize(dims.scrollHeight);
    this._horizontalState.setVisibleSize(dims.viewportWidth);
    this._horizontalState.setScrollSize(dims.scrollWidth);

    if (verticalPositionChanged) {
      this._revealAxis('vertical');
    }
    if (horizontalPositionChanged) {
      this._revealAxis('horizontal');
    }
    this._render();
  }

  /** Reveal both axes (subject to mode/needed), scheduling auto-mode fade-out. */
  reveal(): void {
    if (this._isDisposed) {
      return;
    }
    this._revealAxis('vertical');
    this._revealAxis('horizontal');
    this._render();
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this._endDrag();
    this._clearHideTimer(this._verticalVisibility);
    this._clearHideTimer(this._horizontalVisibility);
    this._disposables.dispose();
    if (this.element.parentNode) {
      this.element.parentNode.removeChild(this.element);
    }
  }

  // --- construction helpers

  private _createTrack(axis: ScrollbarAxis): HTMLElement {
    const track = document.createElement('div');
    track.className = `mythic-scrollbar mythic-scrollbar-${axis} invisible`;
    track.classList.add('mythic-scrollbar', `mythic-scrollbar-${axis}`, 'invisible');
    track.setAttribute?.('role', 'presentation');
    track.setAttribute?.('aria-hidden', 'true');
    track.style.position = 'absolute';
    track.style.pointerEvents = 'none';
    if (axis === 'vertical') {
      track.style.top = '0px';
      track.style.right = '0px';
    } else {
      track.style.bottom = '0px';
      track.style.left = '0px';
    }
    return track;
  }

  private _createSlider(axis: ScrollbarAxis): HTMLElement {
    const slider = document.createElement('div');
    slider.className = 'mythic-scrollbar-slider';
    slider.classList.add('mythic-scrollbar-slider');
    slider.style.position = 'absolute';
    slider.style.touchAction = 'none';
    if (axis === 'vertical') {
      slider.style.top = '0px';
    } else {
      slider.style.left = '0px';
    }
    return slider;
  }

  private _createVerticalState(dims: IScrollbarHostDimensions, pos: IScrollbarHostPosition): ScrollbarState {
    // VS Code gives the vertical scrollbar priority over the horizontal one:
    // its opposite scrollbar size is 0, so it spans the full height.
    return new ScrollbarState(
      0,
      this._options.vertical === 'hidden' ? 0 : this._options.verticalScrollbarSize,
      0,
      dims.viewportHeight,
      dims.scrollHeight,
      pos.scrollTop
    );
  }

  private _createHorizontalState(dims: IScrollbarHostDimensions, pos: IScrollbarHostPosition): ScrollbarState {
    return new ScrollbarState(
      0,
      this._options.horizontal === 'hidden' ? 0 : this._options.horizontalScrollbarSize,
      this._options.vertical === 'hidden' ? 0 : this._options.verticalScrollbarSize,
      dims.viewportWidth,
      dims.scrollWidth,
      pos.scrollLeft
    );
  }

  private _listen(el: HTMLElement, type: string, handler: (e: PointerEvent) => void): void {
    el.addEventListener?.(type, handler as EventListener);
    this._disposables.add(toDisposable(() => el.removeEventListener?.(type, handler as EventListener)));
  }

  private _bindEvents(): void {
    this._listen(this.verticalSlider, 'pointerdown', (e) => this._onSliderPointerDown('vertical', e));
    this._listen(this.horizontalSlider, 'pointerdown', (e) => this._onSliderPointerDown('horizontal', e));
    this._listen(this.verticalTrack, 'pointerdown', (e) => this._onTrackPointerDown('vertical', e));
    this._listen(this.horizontalTrack, 'pointerdown', (e) => this._onTrackPointerDown('horizontal', e));
    // Hover is tracked on the tracks; sliders are their children, so
    // pointerenter/pointerleave on a track covers slider hover too.
    this._listen(this.verticalTrack, 'pointerenter', () => this._onPointerEnter('vertical'));
    this._listen(this.verticalTrack, 'pointerleave', () => this._onPointerLeave('vertical'));
    this._listen(this.horizontalTrack, 'pointerenter', () => this._onPointerEnter('horizontal'));
    this._listen(this.horizontalTrack, 'pointerleave', () => this._onPointerLeave('horizontal'));
  }

  // --- pointer handling

  private _onSliderPointerDown(axis: ScrollbarAxis, e: PointerEvent): void {
    if (this._isDisposed || e.button !== 0) {
      return;
    }
    if (!this._state(axis).isNeeded()) {
      return;
    }
    e.preventDefault?.();
    e.stopPropagation?.();
    this._beginDrag(axis, e, this._slider(axis));
  }

  private _onTrackPointerDown(axis: ScrollbarAxis, e: PointerEvent): void {
    if (this._isDisposed) {
      return;
    }
    // Left button, or any non-mouse pointer (touch), may jump/drag (VS Code).
    if (e.button !== 0 && e.pointerType === 'mouse') {
      return;
    }
    const slider = this._slider(axis);
    if (e.target === slider || (e.target as HTMLElement)?.classList?.contains?.('mythic-scrollbar-slider')) {
      return;
    }
    const state = this._state(axis);
    if (!state.isNeeded()) {
      return;
    }
    if (e.button === 0) {
      e.preventDefault?.();
    }
    e.stopPropagation?.();

    const offset = this._trackOffset(axis, e, this._track(axis));
    const desired = this._options.scrollByPage
      ? state.getDesiredScrollPositionFromOffsetPaged(offset)
      : state.getDesiredScrollPositionFromOffset(offset);
    this._applyDesiredPosition(axis, desired);
    this.update();
    // Like VS Code, a track click continues into a drag from there.
    this._beginDrag(axis, e, this._track(axis));
  }

  private _beginDrag(axis: ScrollbarAxis, e: PointerEvent, element: HTMLElement): void {
    this._endDrag();
    const pointerId = e.pointerId;
    if (pointerId !== undefined && typeof element.setPointerCapture === 'function') {
      try {
        element.setPointerCapture(pointerId);
      } catch (_) {}
    }

    const drag: IActiveDrag = {
      axis,
      pointerId,
      initialPointer: axis === 'vertical' ? ViewScrollbar._pointerY(e) : ViewScrollbar._pointerX(e),
      initialState: this._state(axis).clone(),
      element,
      onMove: () => {},
      onUp: () => {},
    };
    drag.onMove = (moveEvent: PointerEvent) => {
      if (!this._activeDrag || moveEvent.pointerId !== drag.pointerId) {
        return;
      }
      const pointer = drag.axis === 'vertical' ? ViewScrollbar._pointerY(moveEvent) : ViewScrollbar._pointerX(moveEvent);
      const desired = drag.initialState.getDesiredScrollPositionFromDelta(pointer - drag.initialPointer);
      this._applyDesiredPosition(drag.axis, desired);
      this.update();
    };
    drag.onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== drag.pointerId) {
        return;
      }
      this._endDrag();
    };
    this._activeDrag = drag;

    element.addEventListener?.('pointermove', drag.onMove as EventListener);
    element.addEventListener?.('pointerup', drag.onUp as EventListener);
    element.addEventListener?.('pointercancel', drag.onUp as EventListener);

    this._slider(axis).classList.add('active');
    const vis = this._visibility(axis);
    vis.revealed = true;
    vis.fadeOnHide = false;
    this._clearHideTimer(vis);
    this._render();
  }

  private _endDrag(): void {
    const drag = this._activeDrag;
    if (!drag) {
      return;
    }
    this._activeDrag = null;
    if (drag.pointerId !== undefined && typeof drag.element.releasePointerCapture === 'function') {
      try {
        drag.element.releasePointerCapture(drag.pointerId);
      } catch (_) {}
    }
    drag.element.removeEventListener?.('pointermove', drag.onMove as EventListener);
    drag.element.removeEventListener?.('pointerup', drag.onUp as EventListener);
    drag.element.removeEventListener?.('pointercancel', drag.onUp as EventListener);
    this._slider(drag.axis).classList.remove('active');
    this._scheduleHide(drag.axis);
    if (!this._isDisposed) {
      this._render();
    }
  }

  private _applyDesiredPosition(axis: ScrollbarAxis, desired: number): void {
    // ScrollbarState returns unclamped values (VS Code clamps in Scrollable);
    // clamping to the valid scroll range is this component's job.
    const dims = this._host.getDimensions();
    const max = axis === 'vertical'
      ? Math.max(0, dims.scrollHeight - dims.viewportHeight)
      : Math.max(0, dims.scrollWidth - dims.viewportWidth);
    const clamped = Math.min(Math.max(0, desired), max);
    if (axis === 'vertical') {
      this._host.setPosition({ scrollTop: clamped });
    } else {
      this._host.setPosition({ scrollLeft: clamped });
    }
  }

  private _trackOffset(axis: ScrollbarAxis, e: PointerEvent, track: HTMLElement): number {
    if (axis === 'vertical' && typeof e.offsetY === 'number') {
      return e.offsetY;
    }
    if (axis === 'horizontal' && typeof e.offsetX === 'number') {
      return e.offsetX;
    }
    const rect = typeof track.getBoundingClientRect === 'function'
      ? track.getBoundingClientRect()
      : { top: 0, left: 0 };
    return axis === 'vertical'
      ? ViewScrollbar._pointerY(e) - rect.top
      : ViewScrollbar._pointerX(e) - rect.left;
  }

  private static _pointerX(e: PointerEvent): number {
    return typeof e.clientX === 'number' ? e.clientX : (e.pageX ?? 0);
  }

  private static _pointerY(e: PointerEvent): number {
    return typeof e.clientY === 'number' ? e.clientY : (e.pageY ?? 0);
  }

  // --- visibility

  private _onPointerEnter(axis: ScrollbarAxis): void {
    if (this._isDisposed) {
      return;
    }
    const vis = this._visibility(axis);
    vis.hovered = true;
    vis.revealed = true;
    vis.fadeOnHide = false;
    this._clearHideTimer(vis);
    this._render();
  }

  private _onPointerLeave(axis: ScrollbarAxis): void {
    if (this._isDisposed) {
      return;
    }
    this._visibility(axis).hovered = false;
    this._scheduleHide(axis);
    this._render();
  }

  private _revealAxis(axis: ScrollbarAxis): void {
    const vis = this._visibility(axis);
    vis.revealed = true;
    vis.fadeOnHide = false;
    this._scheduleHide(axis);
  }

  private _scheduleHide(axis: ScrollbarAxis): void {
    const vis = this._visibility(axis);
    this._clearHideTimer(vis);
    if (this._isDisposed || vis.hovered || this._activeDrag?.axis === axis) {
      return;
    }
    if (this._options[axis] !== 'auto') {
      return;
    }
    vis.hideTimer = setTimeout(() => {
      vis.hideTimer = null;
      if (this._isDisposed || vis.hovered || this._activeDrag?.axis === axis) {
        return;
      }
      vis.revealed = false;
      vis.fadeOnHide = true;
      this._render();
    }, this._options.hideTimeout);
  }

  private _clearHideTimer(vis: IAxisVisibility): void {
    if (vis.hideTimer !== null) {
      clearTimeout(vis.hideTimer);
      vis.hideTimer = null;
    }
  }

  private _computeVisible(axis: ScrollbarAxis, state: ScrollbarState): boolean {
    if (!state.isNeeded()) {
      return false;
    }
    const mode = this._options[axis];
    if (mode === 'hidden') {
      return false;
    }
    if (mode === 'visible') {
      return true;
    }
    const vis = this._visibility(axis);
    return vis.hovered || vis.revealed || this._activeDrag?.axis === axis;
  }

  // --- rendering

  private _render(): void {
    if (this._isDisposed) {
      return;
    }
    this._renderAxis('vertical');
    this._renderAxis('horizontal');
  }

  private _renderAxis(axis: ScrollbarAxis): void {
    const state = this._state(axis);
    const track = this._track(axis);
    const slider = this._slider(axis);
    const vis = this._visibility(axis);

    if (axis === 'vertical') {
      this._setStyle(track, 'width', `${state.getRectangleSmallSize()}px`);
      this._setStyle(track, 'height', `${state.getRectangleLargeSize()}px`);
      this._setStyle(slider, 'width', `${this._options.verticalSliderSize}px`);
      this._setStyle(slider, 'left', `${Math.floor((this._options.verticalScrollbarSize - this._options.verticalSliderSize) / 2)}px`);
      this._setStyle(slider, 'height', `${state.getSliderSize()}px`);
      this._setStyle(slider, 'transform', `translate3d(0px, ${state.getSliderPosition()}px, 0px)`);
    } else {
      this._setStyle(track, 'height', `${state.getRectangleSmallSize()}px`);
      this._setStyle(track, 'width', `${state.getRectangleLargeSize()}px`);
      this._setStyle(slider, 'height', `${this._options.horizontalSliderSize}px`);
      this._setStyle(slider, 'top', `${Math.floor((this._options.horizontalScrollbarSize - this._options.horizontalSliderSize) / 2)}px`);
      this._setStyle(slider, 'width', `${state.getSliderSize()}px`);
      this._setStyle(slider, 'transform', `translate3d(${state.getSliderPosition()}px, 0px, 0px)`);
    }

    const visible = this._computeVisible(axis, state);
    if (visible) {
      vis.isVisible = true;
      vis.fadeOnHide = false;
      track.classList.add('visible');
      track.classList.remove('invisible');
      track.classList.remove('fade');
      this._setStyle(track, 'pointerEvents', 'auto');
    } else {
      const wasVisible = vis.isVisible;
      vis.isVisible = false;
      track.classList.remove('visible');
      track.classList.add('invisible');
      if (vis.fadeOnHide && state.isNeeded()) {
        // Keep 'fade' while invisible so the eventual CSS transition applies;
        // it is removed when the track is revealed again (above).
        track.classList.add('fade');
      } else if (wasVisible || !vis.fadeOnHide) {
        track.classList.remove('fade');
      }
      this._setStyle(track, 'pointerEvents', 'none');
    }
  }

  private _setStyle(el: HTMLElement, prop: string, value: string): void {
    const style = el.style as unknown as Record<string, string>;
    if (style[prop] !== value) {
      style[prop] = value;
    }
  }

  // --- axis helpers

  private _state(axis: ScrollbarAxis): ScrollbarState {
    return axis === 'vertical' ? this._verticalState : this._horizontalState;
  }

  private _track(axis: ScrollbarAxis): HTMLElement {
    return axis === 'vertical' ? this.verticalTrack : this.horizontalTrack;
  }

  private _slider(axis: ScrollbarAxis): HTMLElement {
    return axis === 'vertical' ? this.verticalSlider : this.horizontalSlider;
  }

  private _visibility(axis: ScrollbarAxis): IAxisVisibility {
    return axis === 'vertical' ? this._verticalVisibility : this._horizontalVisibility;
  }
}
