/**
 * Mythic Editor - Input Controller (Mobile / Gboard / IME Bridge)
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Reference: vs/editor/browser/controller/editContext/textArea/textAreaEditContextInput.js
 *
 * Manages an invisible textarea aligned with the cursor that captures keyboard,
 * Android soft keyboard (Gboard), and IME composition events.
 */

import { Position } from '../core/model/Position';
import { Viewport } from './Viewport';

export interface IInputEvents {
  onType: (text: string) => void;
  onDeleteBackward: () => void;
  onDeleteForward: () => void;
  onEnter: () => void;
  onTab: () => void;
  onArrow: (direction: 'left' | 'right' | 'up' | 'down', expandSelection: boolean) => void;
  onBeforeKeyDown?: (e: KeyboardEvent) => boolean;
  onCompositionStart?: () => void;
  onCompositionEnd?: (data?: string) => void;
  onSelectionOffsetChange?: (startOffset: number, endOffset: number) => void;
  onReplaceRange?: (startOffset: number, endOffset: number, text: string) => void;
  onSave?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
}

export class InputController {
  readonly textArea: HTMLTextAreaElement;
  private readonly viewport: Viewport;
  private isComposing: boolean = false;
  private hasFocus: boolean = false;
  private events: IInputEvents;

  // Surrounding text window state for mobile Gboard spacebar cursor swipe & Android IME sync
  private expectedValue: string = '';
  private expectedSelStart: number = 0;
  private expectedSelEnd: number = 0;
  private contextBaseOffset: number = 0;
  private trackable: boolean = true;
  private ignoreSelectionChangeUntil: number = 0;
  private lastSelectionChangeTime: number = 0;
  private selectionChangeListener: (() => void) | null = null;

  constructor(viewport: Viewport, events: IInputEvents) {
    this.viewport = viewport;
    this.events = events;

    this.textArea = document.createElement('textarea');
    this.textArea.className = 'mythic-inputarea';
    this.textArea.setAttribute('autocomplete', 'off');
    this.textArea.setAttribute('autocorrect', 'off');
    this.textArea.setAttribute('autocapitalize', 'off');
    this.textArea.setAttribute('spellcheck', 'false');
    this.textArea.setAttribute('tabindex', '0');
    this.textArea.setAttribute('inputmode', 'text');
    this.textArea.setAttribute('wrap', 'off');
    this.textArea.setAttribute('rows', '1');

    this.bindEvents();
  }

  private isFocused(): boolean {
    if (typeof document !== 'undefined' && 'activeElement' in document && document.activeElement) {
      return document.activeElement === this.textArea;
    }
    return this.hasFocus;
  }

  private writeContextToTextArea(): void {
    if (this.isComposing || !this.isFocused() || this.textArea.readOnly) {
      return;
    }
    const currentValue = this.textArea.value ?? '';
    const currentStart = typeof this.textArea.selectionStart === 'number' ? this.textArea.selectionStart : -1;
    const currentEnd = typeof this.textArea.selectionEnd === 'number' ? this.textArea.selectionEnd : -1;

    const valueChanged = currentValue !== this.expectedValue;
    const selectionChanged =
      typeof this.textArea.setSelectionRange === 'function' &&
      (currentStart !== this.expectedSelStart || currentEnd !== this.expectedSelEnd);

    if (!valueChanged && !selectionChanged) {
      return;
    }

    this.ignoreSelectionChangeUntil = Date.now() + 100;
    if (valueChanged) {
      this.textArea.value = this.expectedValue;
    }
    if (typeof this.textArea.setSelectionRange === 'function') {
      try {
        this.textArea.setSelectionRange(this.expectedSelStart, this.expectedSelEnd);
      } catch (_) {}
    }
  }

  /**
   * Synchronizes the hidden textarea with a bounded window of text around the cursor
   * so Android Gboard's spacebar swipe gesture and InputConnection selection updates work.
   */
  setContext(
    value: string,
    selStart: number,
    selEnd: number,
    baseOffset: number,
    trackable: boolean = true
  ): void {
    const clampedStart = Math.max(0, Math.min(selStart, value.length));
    const clampedEnd = Math.max(clampedStart, Math.min(selEnd, value.length));
    this.expectedValue = value;
    this.expectedSelStart = clampedStart;
    this.expectedSelEnd = clampedEnd;
    this.contextBaseOffset = Math.max(0, baseOffset);
    this.trackable = trackable;
    this.writeContextToTextArea();
  }

  getContextWindow(): { value: string; selStart: number; selEnd: number; baseOffset: number } {
    return {
      value: this.expectedValue,
      selStart: this.expectedSelStart,
      selEnd: this.expectedSelEnd,
      baseOffset: this.contextBaseOffset
    };
  }

  focus(): void {
    this.hasFocus = true;
    this.textArea.readOnly = false;
    this.textArea.removeAttribute('readonly');
    this.textArea.setAttribute('inputmode', 'text');
    this.ignoreSelectionChangeUntil = Date.now() + 100;
    try {
      this.textArea.focus({ preventScroll: true });
    } catch (_) {
      this.textArea.focus();
    }
    this.writeContextToTextArea();

    // Explicitly notify Android host to show the soft keyboard
    if (typeof (window as unknown as { CrestAndroidBridge?: { showKeyboard: () => void } }).CrestAndroidBridge?.showKeyboard === 'function') {
      try {
        (window as unknown as { CrestAndroidBridge: { showKeyboard: () => void } }).CrestAndroidBridge.showKeyboard();
      } catch (_) {}
    }
  }

  blur(): void {
    this.hasFocus = false;
    this.textArea.readOnly = true;
    this.textArea.setAttribute('inputmode', 'none');
    try {
      this.textArea.blur();
    } catch (_) {}
    if (typeof (window as unknown as { CrestAndroidBridge?: { hideKeyboard: () => void } }).CrestAndroidBridge?.hideKeyboard === 'function') {
      try {
        (window as unknown as { CrestAndroidBridge: { hideKeyboard: () => void } }).CrestAndroidBridge.hideKeyboard();
      } catch (_) {}
    }
  }

  updatePosition(cursorPosition: Position, lineContent?: string, overrideLeft?: number): void {
    const top = this.viewport.getLineTop(cursorPosition.lineNumber);
    const left = overrideLeft !== undefined ? overrideLeft : this.viewport.getColumnLeft(cursorPosition.column, lineContent);
    this.textArea.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }

  dispose(): void {
    if (
      this.selectionChangeListener &&
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('selectionchange', this.selectionChangeListener);
      this.selectionChangeListener = null;
    }
  }

  private handleTextAreaDiffInput(actualValue: string): void {
    const prev = this.expectedValue;
    if (actualValue === prev) {
      this.writeContextToTextArea();
      return;
    }

    const actualSelStart =
      typeof this.textArea.selectionStart === 'number' ? this.textArea.selectionStart : actualValue.length;
    const actualSelEnd =
      typeof this.textArea.selectionEnd === 'number' ? this.textArea.selectionEnd : actualSelStart;

    const maxSuffix = Math.max(
      0,
      Math.min(prev.length - this.expectedSelEnd, actualValue.length - actualSelEnd)
    );
    let suffix = 0;
    while (
      suffix < maxSuffix &&
      prev.charCodeAt(prev.length - 1 - suffix) === actualValue.charCodeAt(actualValue.length - 1 - suffix)
    ) {
      suffix++;
    }

    const maxPrefix = Math.max(
      0,
      Math.min(prev.length - suffix, actualValue.length - suffix, Math.max(this.expectedSelStart, actualSelStart))
    );
    let prefix = 0;
    while (
      prefix < maxPrefix &&
      prev.charCodeAt(prefix) === actualValue.charCodeAt(prefix)
    ) {
      prefix++;
    }

    const deletedLen = prev.length - prefix - suffix;
    const inserted = actualValue.slice(prefix, actualValue.length - suffix);

    if (deletedLen === 0 && prefix === this.expectedSelStart && this.expectedSelStart === this.expectedSelEnd) {
      if (inserted.length > 0) {
        this.events.onType(inserted);
      }
    } else if (deletedLen === 1 && inserted === '' && prefix + 1 === this.expectedSelStart && this.expectedSelStart === this.expectedSelEnd) {
      this.events.onDeleteBackward();
    } else if (this.events.onReplaceRange && this.trackable) {
      this.events.onReplaceRange(
        this.contextBaseOffset + prefix,
        this.contextBaseOffset + prefix + deletedLen,
        inserted
      );
    } else if (inserted.length > 0) {
      this.events.onType(inserted);
    }

    this.writeContextToTextArea();
  }

  private bindEvents(): void {
    let beforeInputHandled = false;

    this.textArea.addEventListener('focus', () => {
      this.hasFocus = true;
      this.ignoreSelectionChangeUntil = Date.now() + 100;
      this.writeContextToTextArea();
    });

    this.textArea.addEventListener('blur', () => {
      this.hasFocus = false;
    });

    // Keyboard events
    this.textArea.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!this.isComposing && this.events.onBeforeKeyDown?.(e)) {
        this.ignoreSelectionChangeUntil = Date.now() + 100;
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        if (e.key === 's' || e.key === 'S') {
          e.preventDefault();
          this.events.onSave?.();
          return;
        }
        if (e.key === 'z' || e.key === 'Z') {
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          if (e.shiftKey) {
            this.events.onRedo?.();
          } else {
            this.events.onUndo?.();
          }
          return;
        }
        if (e.key === 'y' || e.key === 'Y') {
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onRedo?.();
          return;
        }
      }

      if (this.isComposing) return;

      switch (e.key) {
        case 'Enter':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onEnter();
          break;
        case 'Backspace':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onDeleteBackward();
          break;
        case 'Delete':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onDeleteForward();
          break;
        case 'Tab':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onTab();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onArrow('left', e.shiftKey);
          break;
        case 'ArrowRight':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onArrow('right', e.shiftKey);
          break;
        case 'ArrowUp':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onArrow('up', e.shiftKey);
          break;
        case 'ArrowDown':
          e.preventDefault();
          this.ignoreSelectionChangeUntil = Date.now() + 100;
          this.events.onArrow('down', e.shiftKey);
          break;
      }
    });

    // Composition events (Gboard / Android IME)
    this.textArea.addEventListener('compositionstart', () => {
      this.isComposing = true;
      this.events.onCompositionStart?.();
    });

    this.textArea.addEventListener('compositionend', (e: CompositionEvent) => {
      this.isComposing = false;
      this.ignoreSelectionChangeUntil = Date.now() + 100;
      if (e.data) {
        this.events.onType(e.data);
      }
      this.events.onCompositionEnd?.(e.data);
      this.writeContextToTextArea();
    });

    // Modern input & beforeinput events (including Android soft keyboard Undo/Redo)
    this.textArea.addEventListener('beforeinput', (e: InputEvent) => {
      if (this.isComposing) return;
      this.ignoreSelectionChangeUntil = Date.now() + 100;

      if (e.inputType === 'historyUndo') {
        e.preventDefault();
        this.events.onUndo?.();
        return;
      } else if (e.inputType === 'historyRedo') {
        e.preventDefault();
        this.events.onRedo?.();
        return;
      }

      if ((e.inputType === 'insertText' || e.inputType === 'insertReplacementText') && e.data) {
        beforeInputHandled = true;
        e.preventDefault();
        this.events.onType(e.data);
        // Restore synced context in next tick in case Android WebView mutated textarea
        setTimeout(() => {
          this.writeContextToTextArea();
          beforeInputHandled = false;
        }, 0);
      } else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') {
        e.preventDefault();
        this.events.onEnter();
      } else if (e.inputType === 'deleteContentBackward') {
        e.preventDefault();
        this.events.onDeleteBackward();
      } else if (e.inputType === 'deleteContentForward') {
        e.preventDefault();
        this.events.onDeleteForward();
      }
    });

    // Fallback standard input event (diff-based against expected surrounding window)
    this.textArea.addEventListener('input', () => {
      if (this.isComposing) return;
      this.ignoreSelectionChangeUntil = Date.now() + 100;
      if (beforeInputHandled) {
        this.writeContextToTextArea();
        beforeInputHandled = false;
        return;
      }
      const val = this.textArea.value ?? '';
      if (val !== this.expectedValue) {
        this.handleTextAreaDiffInput(val);
      }
    });

    // Paste event
    this.textArea.addEventListener('paste', (e: ClipboardEvent) => {
      e.preventDefault();
      this.ignoreSelectionChangeUntil = Date.now() + 100;
      const text = e.clipboardData?.getData('text/plain');
      if (text) {
        this.events.onType(text);
      }
    });

    // Android Gboard spacebar cursor glide & native selectionchange bridge
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.selectionChangeListener = () => {
        if (!this.isFocused() || this.isComposing || !this.trackable || this.textArea.readOnly) {
          return;
        }
        const now = Date.now();
        if (now - this.lastSelectionChangeTime < 5) {
          return;
        }
        this.lastSelectionChangeTime = now;
        if (now < this.ignoreSelectionChangeUntil) {
          return;
        }
        if ((this.textArea.value ?? '') !== this.expectedValue) {
          return;
        }
        if (typeof this.textArea.selectionStart !== 'number' || typeof this.textArea.selectionEnd !== 'number') {
          return;
        }
        const newStart = this.textArea.selectionStart;
        const newEnd = this.textArea.selectionEnd;
        if (newStart === this.expectedSelStart && newEnd === this.expectedSelEnd) {
          return;
        }

        this.expectedSelStart = newStart;
        this.expectedSelEnd = newEnd;
        this.events.onSelectionOffsetChange?.(
          this.contextBaseOffset + newStart,
          this.contextBaseOffset + newEnd
        );
      };
      document.addEventListener('selectionchange', this.selectionChangeListener);
    }
  }
}
