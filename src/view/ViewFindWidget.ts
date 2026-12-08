/**
 * Mythic Editor - Find & Replace Widget UI
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/find/browser/findWidget.ts
 */

import { FindReplaceState, FindReplaceStateChangedEvent } from '../core/find/FindState';
import { MATCHES_LIMIT } from '../core/find/TextModelSearch';
import type { FindController } from './FindController';

export class ViewFindWidget {
  readonly element: HTMLElement;

  private readonly toggleReplaceBtn: HTMLButtonElement;
  private readonly findPart: HTMLElement;
  private readonly findInputWrap: HTMLElement;
  private readonly findInput: HTMLInputElement;
  private readonly caseBtn: HTMLButtonElement;
  private readonly wholeWordBtn: HTMLButtonElement;
  private readonly regexBtn: HTMLButtonElement;
  private readonly matchesCountEl: HTMLElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly inSelectionBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private readonly replacePart: HTMLElement;
  private readonly replaceInputWrap: HTMLElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly preserveCaseBtn: HTMLButtonElement;
  private readonly replaceOneBtn: HTMLButtonElement;
  private readonly replaceAllBtn: HTMLButtonElement;

  private readonly errorEl: HTMLElement;

  private readonly unsubscribeState: () => void;
  private disposed = false;

  constructor(
    private readonly controller: FindController,
    private readonly state: FindReplaceState,
    private readonly mountContainer: HTMLElement
  ) {
    this.element = document.createElement('div');
    this.element.className = 'mythic-find-widget';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-label', 'Find and Replace');
    this.element.setAttribute('aria-hidden', 'true');

    // Left Toggle Replace Chevron
    this.toggleReplaceBtn = this.createIconButton(
      'mythic-find-toggle-replace',
      'Toggle Replace',
      '▸'
    );
    this.toggleReplaceBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.state.change({ isReplaceRevealed: !this.state.isReplaceRevealed }, false);
    });
    this.element.appendChild(this.toggleReplaceBtn);

    // Main content column (Find row + Replace row)
    const rowsWrap = document.createElement('div');
    rowsWrap.className = 'mythic-find-rows';

    // === Find Row ===
    this.findPart = document.createElement('div');
    this.findPart.className = 'mythic-find-part';

    this.findInputWrap = document.createElement('div');
    this.findInputWrap.className = 'mythic-find-input-box';

    this.findInput = document.createElement('input');
    this.findInput.type = 'text';
    this.findInput.className = 'mythic-find-input';
    this.findInput.placeholder = 'Find';
    this.findInput.setAttribute('aria-label', 'Find');
    this.findInput.setAttribute('autocomplete', 'off');
    this.findInput.setAttribute('spellcheck', 'false');

    const findOptionsWrap = document.createElement('div');
    findOptionsWrap.className = 'mythic-find-input-options';

    this.caseBtn = this.createToggleButton('Match Case (Alt+C)', 'Aa', () =>
      this.controller.toggleCaseSensitive()
    );
    this.wholeWordBtn = this.createToggleButton('Match Whole Word (Alt+W)', 'ab', () =>
      this.controller.toggleWholeWord()
    );
    this.wholeWordBtn.classList.add('mythic-find-whole-word-btn');
    this.regexBtn = this.createToggleButton('Use Regular Expression (Alt+R)', '.*', () =>
      this.controller.toggleRegex()
    );

    findOptionsWrap.appendChild(this.caseBtn);
    findOptionsWrap.appendChild(this.wholeWordBtn);
    findOptionsWrap.appendChild(this.regexBtn);

    this.findInputWrap.appendChild(this.findInput);
    this.findInputWrap.appendChild(findOptionsWrap);
    this.findPart.appendChild(this.findInputWrap);

    this.matchesCountEl = document.createElement('div');
    this.matchesCountEl.className = 'mythic-find-matches-count';
    this.matchesCountEl.textContent = 'No results';
    this.findPart.appendChild(this.matchesCountEl);

    const findActions = document.createElement('div');
    findActions.className = 'mythic-find-actions';

    this.prevBtn = this.createIconButton(
      'mythic-find-action-btn',
      'Previous Match (Shift+Enter)',
      '↑'
    );
    this.prevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.controller.moveToPrevMatch();
    });

    this.nextBtn = this.createIconButton(
      'mythic-find-action-btn',
      'Next Match (Enter)',
      '↓'
    );
    this.nextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.controller.moveToNextMatch();
    });

    this.inSelectionBtn = this.createToggleButton(
      'Find in Selection (Alt+L)',
      '≡',
      () => this.controller.toggleSearchScope()
    );
    this.inSelectionBtn.classList.add('mythic-find-action-btn');

    this.closeBtn = this.createIconButton(
      'mythic-find-action-btn mythic-find-close-btn',
      'Close (Escape)',
      '×'
    );
    this.closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.controller.closeFindWidget();
    });

    findActions.appendChild(this.prevBtn);
    findActions.appendChild(this.nextBtn);
    findActions.appendChild(this.inSelectionBtn);
    findActions.appendChild(this.closeBtn);
    this.findPart.appendChild(findActions);

    // === Replace Row ===
    this.replacePart = document.createElement('div');
    this.replacePart.className = 'mythic-replace-part';

    this.replaceInputWrap = document.createElement('div');
    this.replaceInputWrap.className = 'mythic-find-input-box';

    this.replaceInput = document.createElement('input');
    this.replaceInput.type = 'text';
    this.replaceInput.className = 'mythic-find-input';
    this.replaceInput.placeholder = 'Replace';
    this.replaceInput.setAttribute('aria-label', 'Replace');
    this.replaceInput.setAttribute('autocomplete', 'off');
    this.replaceInput.setAttribute('spellcheck', 'false');

    const replaceOptionsWrap = document.createElement('div');
    replaceOptionsWrap.className = 'mythic-find-input-options';

    this.preserveCaseBtn = this.createToggleButton('Preserve Case (Alt+P)', 'AB', () =>
      this.controller.togglePreserveCase()
    );
    replaceOptionsWrap.appendChild(this.preserveCaseBtn);

    this.replaceInputWrap.appendChild(this.replaceInput);
    this.replaceInputWrap.appendChild(replaceOptionsWrap);
    this.replacePart.appendChild(this.replaceInputWrap);

    const replaceActions = document.createElement('div');
    replaceActions.className = 'mythic-replace-actions';

    this.replaceOneBtn = this.createIconButton(
      'mythic-find-action-btn',
      'Replace (Enter)',
      '⇄'
    );
    this.replaceOneBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.controller.replace();
    });

    this.replaceAllBtn = this.createIconButton(
      'mythic-find-action-btn',
      'Replace All (Ctrl+Alt+Enter)',
      '⇄*'
    );
    this.replaceAllBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.controller.replaceAll();
    });

    replaceActions.appendChild(this.replaceOneBtn);
    replaceActions.appendChild(this.replaceAllBtn);
    this.replacePart.appendChild(replaceActions);

    // Error tooltip
    this.errorEl = document.createElement('div');
    this.errorEl.className = 'mythic-find-error';
    this.errorEl.style.display = 'none';

    rowsWrap.appendChild(this.findPart);
    rowsWrap.appendChild(this.replacePart);
    rowsWrap.appendChild(this.errorEl);
    this.element.appendChild(rowsWrap);

    this.bindInputEvents();
    this.unsubscribeState = this.state.onFindReplaceStateChange((e) => this.syncFromState(e));
    this.mountContainer.appendChild(this.element);
    this.syncAllFromState();
  }

  private createIconButton(className: string, title: string, label: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.textContent = label;
    return btn;
  }

  private createToggleButton(
    title: string,
    label: string,
    onToggle: () => void
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mythic-find-toggle-btn';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = label;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      onToggle();
    });
    return btn;
  }

  private bindInputEvents(): void {
    // Prevent pointer/mouse/click events inside widget from stealing focus back to editor
    this.element.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    this.element.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    this.element.addEventListener('touchstart', (e) => {
      e.stopPropagation();
    }, { passive: true });
    this.element.addEventListener('touchend', (e) => {
      e.stopPropagation();
    }, { passive: true });

    this.findInput.addEventListener('input', () => {
      this.controller.setSearchString(this.findInput.value);
    });

    this.replaceInput.addEventListener('input', () => {
      this.controller.setReplaceString(this.replaceInput.value);
    });

    this.findInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (this.handleSharedKeyDown(e)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          this.controller.moveToPrevMatch();
        } else {
          this.controller.moveToNextMatch();
        }
      }
    });

    this.replaceInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (this.handleSharedKeyDown(e)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.altKey) {
          this.controller.replaceAll();
        } else {
          this.controller.replace();
        }
      }
    });

    this.element.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.target !== this.findInput && e.target !== this.replaceInput) {
        this.handleSharedKeyDown(e);
      }
    });
  }

  private handleSharedKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.controller.closeFindWidget();
      return true;
    }

    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      e.stopPropagation();
      this.focusFindInput();
      return true;
    }

    if ((e.ctrlKey || e.metaKey) && (e.key === 'h' || e.key === 'H')) {
      e.preventDefault();
      e.stopPropagation();
      this.state.change({ isReplaceRevealed: true }, false);
      this.focusReplaceInput();
      return true;
    }

    if (e.key === 'F3') {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        this.controller.moveToPrevMatch();
      } else {
        this.controller.moveToNextMatch();
      }
      return true;
    }

    if (e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === 'c') {
        e.preventDefault();
        e.stopPropagation();
        this.controller.toggleCaseSensitive();
        return true;
      }
      if (k === 'w') {
        e.preventDefault();
        e.stopPropagation();
        this.controller.toggleWholeWord();
        return true;
      }
      if (k === 'r') {
        e.preventDefault();
        e.stopPropagation();
        this.controller.toggleRegex();
        return true;
      }
      if (k === 'l') {
        e.preventDefault();
        e.stopPropagation();
        this.controller.toggleSearchScope();
        return true;
      }
      if (k === 'p') {
        e.preventDefault();
        e.stopPropagation();
        this.controller.togglePreserveCase();
        return true;
      }
    }

    return false;
  }

  focusFindInput(): void {
    this.findInput.focus();
    if (typeof this.findInput.select === 'function') {
      this.findInput.select();
    }
  }

  focusReplaceInput(): void {
    this.replaceInput.focus();
    if (typeof this.replaceInput.select === 'function') {
      this.replaceInput.select();
    }
  }

  setRegexError(message: string | null): void {
    if (message) {
      this.findInputWrap.classList.add('has-error');
      this.errorEl.textContent = message;
      this.errorEl.style.display = 'block';
    } else {
      this.findInputWrap.classList.remove('has-error');
      this.errorEl.textContent = '';
      this.errorEl.style.display = 'none';
    }
    this.updateHostTopPadding();
  }

  getWidgetHeight(): number {
    if (!this.state.isRevealed) return 0;
    const measured = this.element.offsetHeight;
    if (measured > 0) return measured;
    const base = this.state.isReplaceRevealed ? 68 : 38;
    const hasError = this.errorEl.style.display === 'block';
    return hasError ? base + 22 : base;
  }

  private updateHostTopPadding(): void {
    this.controller.updateEditorTopPadding(this.getWidgetHeight());
  }

  private setClass(el: HTMLElement, token: string, enabled: boolean): void {
    if (enabled) {
      el.classList.add(token);
    } else {
      el.classList.remove(token);
    }
  }

  private syncFromState(e: FindReplaceStateChangedEvent): void {
    if (e.isRevealed) {
      this.setClass(this.element, 'visible', this.state.isRevealed);
      this.element.setAttribute('aria-hidden', this.state.isRevealed ? 'false' : 'true');
      this.updateHostTopPadding();
    }
    if (e.isReplaceRevealed) {
      this.setClass(this.element, 'replace-toggled', this.state.isReplaceRevealed);
      this.toggleReplaceBtn.textContent = this.state.isReplaceRevealed ? '▾' : '▸';
      this.toggleReplaceBtn.setAttribute(
        'aria-expanded',
        this.state.isReplaceRevealed ? 'true' : 'false'
      );
      this.updateHostTopPadding();
    }
    if (e.searchString && this.findInput.value !== this.state.searchString) {
      this.findInput.value = this.state.searchString;
    }
    if (e.replaceString && this.replaceInput.value !== this.state.replaceString) {
      this.replaceInput.value = this.state.replaceString;
    }
    if (e.matchCase) {
      this.setToggleActive(this.caseBtn, this.state.matchCase);
    }
    if (e.wholeWord) {
      this.setToggleActive(this.wholeWordBtn, this.state.wholeWord);
    }
    if (e.isRegex) {
      this.setToggleActive(this.regexBtn, this.state.isRegex);
    }
    if (e.preserveCase) {
      this.setToggleActive(this.preserveCaseBtn, this.state.preserveCase);
    }
    if (e.searchScope) {
      this.setToggleActive(this.inSelectionBtn, this.state.searchScope !== null);
    }
    if (e.matchesCount || e.matchesPosition || e.searchString) {
      this.updateMatchesCount();
    }
  }

  private syncAllFromState(): void {
    this.setClass(this.element, 'visible', this.state.isRevealed);
    this.setClass(this.element, 'replace-toggled', this.state.isReplaceRevealed);
    this.element.setAttribute('aria-hidden', this.state.isRevealed ? 'false' : 'true');
    this.toggleReplaceBtn.textContent = this.state.isReplaceRevealed ? '▾' : '▸';
    this.findInput.value = this.state.searchString;
    this.replaceInput.value = this.state.replaceString;
    this.setToggleActive(this.caseBtn, this.state.matchCase);
    this.setToggleActive(this.wholeWordBtn, this.state.wholeWord);
    this.setToggleActive(this.regexBtn, this.state.isRegex);
    this.setToggleActive(this.preserveCaseBtn, this.state.preserveCase);
    this.setToggleActive(this.inSelectionBtn, this.state.searchScope !== null);
    this.updateMatchesCount();
  }

  private setToggleActive(btn: HTMLButtonElement, active: boolean): void {
    this.setClass(btn, 'active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }

  private updateMatchesCount(): void {
    const count = this.state.matchesCount;
    const pos = this.state.matchesPosition;
    const hasSearch = this.state.searchString.length > 0;

    if (!hasSearch) {
      this.matchesCountEl.textContent = 'No results';
      this.matchesCountEl.classList.remove('no-results');
      this.prevBtn.disabled = true;
      this.nextBtn.disabled = true;
      this.replaceOneBtn.disabled = true;
      this.replaceAllBtn.disabled = true;
      return;
    }

    if (count === 0) {
      this.matchesCountEl.textContent = 'No results';
      this.matchesCountEl.classList.add('no-results');
      this.prevBtn.disabled = true;
      this.nextBtn.disabled = true;
      this.replaceOneBtn.disabled = true;
      this.replaceAllBtn.disabled = true;
      return;
    }

    const countLabel = count >= MATCHES_LIMIT ? `${MATCHES_LIMIT}+` : String(count);
    const posLabel = pos > 0 ? String(pos) : '?';
    this.matchesCountEl.textContent = `${posLabel} of ${countLabel}`;
    this.matchesCountEl.classList.remove('no-results');
    this.prevBtn.disabled = false;
    this.nextBtn.disabled = false;
    this.replaceOneBtn.disabled = false;
    this.replaceAllBtn.disabled = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.updateEditorTopPadding(0);
    this.unsubscribeState();
    this.element.remove();
  }
}
