/**
 * Mythic Editor - Find & Replace Controller
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/find/browser/findController.ts & findModel.ts
 */

import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { FindReplaceState, FindReplaceStateChangedEvent } from '../core/find/FindState';
import { parseReplaceString } from '../core/find/ReplacePattern';
import {
  FindMatch,
  MATCHES_LIMIT,
  SearchParams,
  USUAL_WORD_SEPARATORS,
  findMatches
} from '../core/find/TextModelSearch';
import { IPosition, Position } from '../core/model/Position';
import { IRange, Range } from '../core/model/Range';
import { Selection } from '../core/model/Selection';
import { FindDecorations } from './FindDecorations';
import { ViewDecorations } from './ViewDecorations';
import { ViewFindWidget } from './ViewFindWidget';

export interface IFindStartOptions {
  forceReveal?: boolean;
  seedSearchStringFromSelection?: 'never' | 'always' | 'single-line';
  seedSearchStringFromNonEmptySelection?: boolean;
  shouldFocus?: boolean;
  shouldAnimate?: boolean;
  findInSelection?: boolean;
  isReplaceRevealed?: boolean;
}

export interface IFindControllerHost {
  getBuffer(): ITextBuffer;
  getSelection(): Selection;
  setSelection(selection: Selection, origin?: 'navigation' | 'edit'): void;
  revealRangeInCenter(range: IRange): void;
  getWordAtPosition(position: IPosition): { word: string; startColumn: number; endColumn: number } | null;
  applyTransactionalEdit(
    edits: Array<{ range: IRange; text: string }>,
    finalSelection?: Selection,
    undoStopBefore?: boolean,
    undoStopAfter?: boolean
  ): void;
  getDecorations(): ViewDecorations;
  requestRender(): void;
  focusEditor(): void;
  setTopPadding?(px: number, adjustScroll?: boolean): void;
}

export class FindController {
  readonly state: FindReplaceState;
  readonly decorations: FindDecorations;
  private widget: ViewFindWidget | null = null;

  private ignoreModelContentChanged = false;
  private researchTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private unsubscribeState: () => void;

  constructor(
    private readonly host: IFindControllerHost,
    mountContainer?: HTMLElement
  ) {
    this.state = new FindReplaceState();
    this.decorations = new FindDecorations(
      host.getDecorations(),
      () => host.getBuffer()
    );

    this.unsubscribeState = this.state.onFindReplaceStateChange((e) => {
      this.onStateChanged(e);
    });

    if (mountContainer) {
      this.widget = new ViewFindWidget(this, this.state, mountContainer);
    }
  }

  getWidget(): ViewFindWidget | null {
    return this.widget;
  }

  isVisible(): boolean {
    return this.state.isRevealed;
  }

  updateEditorTopPadding(heightPx: number): void {
    this.host.setTopPadding?.(heightPx, true);
  }

  /**
   * Opens the Find widget (Ctrl+F / Cmd+F).
   */
  start(opts: IFindStartOptions = {}): void {
    const {
      forceReveal = true,
      seedSearchStringFromSelection = 'single-line',
      seedSearchStringFromNonEmptySelection = false,
      shouldFocus = true,
      findInSelection = false,
      isReplaceRevealed
    } = opts;

    const selection = this.host.getSelection();
    const buffer = this.host.getBuffer();
    let searchString: string | undefined;

    if (!selection.isEmpty() && selection.startLineNumber === selection.endLineNumber) {
      searchString = buffer.getValueInRange(selection);
    } else if (
      selection.isEmpty() &&
      seedSearchStringFromSelection === 'always' &&
      !seedSearchStringFromNonEmptySelection
    ) {
      const word = this.host.getWordAtPosition(selection.getPosition());
      if (word) {
        searchString = word.word;
      }
    }

    let searchScope = this.state.searchScope;
    if (findInSelection && !selection.isEmpty()) {
      searchScope = [new Range(
        selection.startLineNumber,
        selection.startColumn,
        selection.endLineNumber,
        selection.endColumn
      )];
    }

    const newState: {
      isRevealed?: boolean;
      isReplaceRevealed?: boolean;
      searchString?: string;
      searchScope?: Range[] | null;
    } = {};

    if (forceReveal) {
      newState.isRevealed = true;
    }
    if (isReplaceRevealed !== undefined) {
      newState.isReplaceRevealed = isReplaceRevealed;
    }
    if (searchString !== undefined && searchString.length > 0) {
      newState.searchString = searchString;
    }
    if (findInSelection) {
      newState.searchScope = searchScope;
    }

    this.decorations.setStartPosition(selection.getStartPosition());
    this.state.change(newState, false);

    if (shouldFocus && this.widget) {
      this.widget.focusFindInput();
    }
  }

  /**
   * Opens the Find & Replace widget (Ctrl+H / Cmd+H).
   */
  startReplace(opts: Omit<IFindStartOptions, 'isReplaceRevealed'> = {}): void {
    this.start({
      ...opts,
      isReplaceRevealed: true
    });
    if (opts.shouldFocus !== false && this.widget) {
      if (this.state.searchString.length > 0) {
        this.widget.focusReplaceInput();
      } else {
        this.widget.focusFindInput();
      }
    }
  }

  closeFindWidget(): void {
    this.clearResearchTimer();
    this.decorations.reset();
    this.state.change(
      {
        isRevealed: false,
        searchScope: null
      },
      false
    );
    this.host.requestRender();
    this.host.focusEditor();
  }

  toggleCaseSensitive(): void {
    this.state.change({ matchCase: !this.state.matchCase }, false);
  }

  toggleWholeWord(): void {
    this.state.change({ wholeWord: !this.state.wholeWord }, false);
  }

  toggleRegex(): void {
    this.state.change({ isRegex: !this.state.isRegex }, false);
  }

  togglePreserveCase(): void {
    this.state.change({ preserveCase: !this.state.preserveCase }, false);
  }

  toggleSearchScope(): void {
    if (this.state.searchScope) {
      this.state.change({ searchScope: null }, false);
      return;
    }
    const sel = this.host.getSelection();
    if (sel.isEmpty()) {
      return;
    }
    let endLine = sel.endLineNumber;
    let endCol = sel.endColumn;
    if (sel.startLineNumber !== sel.endLineNumber && endCol === 1) {
      endLine = Math.max(sel.startLineNumber, endLine - 1);
      endCol = this.host.getBuffer().getLineLength(endLine) + 1;
    }
    this.state.change(
      {
        searchScope: [new Range(sel.startLineNumber, sel.startColumn, endLine, endCol)]
      },
      false
    );
  }

  setSearchString(searchString: string): void {
    this.state.change({ searchString }, true);
  }

  setReplaceString(replaceString: string): void {
    this.state.change({ replaceString }, false);
  }

  /**
   * Moves selection to the next match (F3 / Enter in find input).
   */
  moveToNextMatch(): boolean {
    if (!this.state.isRevealed) {
      this.research(false);
    }
    const count = this.decorations.getCount();
    if (count === 0) {
      return false;
    }

    const selection = this.host.getSelection();
    const afterPos = new Position(selection.endLineNumber, selection.endColumn);
    let nextMatch = this.decorations.matchAfterPosition(afterPos);

    if (!nextMatch && this.state.loop) {
      nextMatch = this.decorations.getMatchAt(0)?.range ?? null;
    }

    // If current selection already equals nextMatch and there are > 1 matches, advance past it
    if (
      nextMatch &&
      nextMatch.equalsRange(selection) &&
      count > 1
    ) {
      const idx = this.decorations.getMatchIndex(nextMatch);
      if (idx > 0 && idx < count) {
        nextMatch = this.decorations.getMatchAt(idx)?.range ?? null;
      } else if (this.state.loop) {
        nextMatch = this.decorations.getMatchAt(0)?.range ?? null;
      }
    }

    if (!nextMatch) {
      return false;
    }

    this.selectMatch(nextMatch);
    return true;
  }

  /**
   * Moves selection to the previous match (Shift+F3 / Shift+Enter in find input).
   */
  moveToPrevMatch(): boolean {
    if (!this.state.isRevealed) {
      this.research(false);
    }
    const count = this.decorations.getCount();
    if (count === 0) {
      return false;
    }

    const selection = this.host.getSelection();
    const beforePos = new Position(selection.startLineNumber, selection.startColumn);
    let prevMatch = this.decorations.matchBeforePosition(beforePos);

    if (!prevMatch && this.state.loop) {
      prevMatch = this.decorations.getMatchAt(count - 1)?.range ?? null;
    }

    if (!prevMatch) {
      return false;
    }

    this.selectMatch(prevMatch);
    return true;
  }

  /**
   * Ctrl+F3 / Ctrl+Shift+F3: seeds search from selection/word and jumps to next/prev match.
   */
  nextSelectionMatch(forward: boolean = true): boolean {
    const sel = this.host.getSelection();
    const buffer = this.host.getBuffer();
    let needle = '';
    if (!sel.isEmpty() && sel.startLineNumber === sel.endLineNumber) {
      needle = buffer.getValueInRange(sel);
    } else {
      const word = this.host.getWordAtPosition(sel.getPosition());
      if (word) {
        needle = word.word;
      }
    }

    if (!needle) {
      return false;
    }

    this.state.change({ searchString: needle }, false);
    return forward ? this.moveToNextMatch() : this.moveToPrevMatch();
  }

  /**
   * Replaces the currently selected match (or jumps to next match if cursor isn't on one).
   */
  replace(): boolean {
    if (!this.state.isRevealed) {
      this.startReplace();
      return false;
    }

    const count = this.decorations.getCount();
    if (count === 0) {
      return false;
    }

    const currentSel = this.host.getSelection();
    const currentMatch = this.state.currentMatch;

    if (!currentMatch || !currentSel.equalsRange(currentMatch)) {
      return this.moveToNextMatch();
    }

    const matchIndex = this.decorations.getMatchIndex(currentMatch);
    const findMatch = matchIndex > 0 ? this.decorations.getMatchAt(matchIndex - 1) : null;
    if (!findMatch) {
      return false;
    }

    const replacePattern = parseReplaceString(this.state.replaceString);
    const replaceText = replacePattern.buildReplaceString(
      findMatch.matches,
      this.state.preserveCase
    );

    const startOffset = this.host.getBuffer().getOffsetAt(currentMatch.getStartPosition());
    this.ignoreModelContentChanged = true;
    try {
      this.host.applyTransactionalEdit(
        [{ range: currentMatch, text: replaceText }],
        undefined,
        true,
        true
      );
    } finally {
      this.ignoreModelContentChanged = false;
    }

    const endPos = this.host.getBuffer().getPositionAt(startOffset + replaceText.length);
    this.host.setSelection(new Selection(endPos.lineNumber, endPos.column, endPos.lineNumber, endPos.column), 'edit');
    this.decorations.setStartPosition(endPos);

    this.research(true);
    return true;
  }

  /**
   * Replaces all matches in a single atomic transaction (undoable in one Ctrl+Z).
   */
  replaceAll(): number {
    if (!this.state.isRevealed) {
      this.startReplace();
      return 0;
    }

    const matches = this.decorations.getMatches();
    if (matches.length === 0) {
      return 0;
    }

    const replacePattern = parseReplaceString(this.state.replaceString);
    const edits: Array<{ range: IRange; text: string }> = [];

    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const text = replacePattern.buildReplaceString(m.matches, this.state.preserveCase);
      edits.push({ range: m.range, text });
    }

    this.ignoreModelContentChanged = true;
    try {
      this.host.applyTransactionalEdit(edits, undefined, true, true);
    } finally {
      this.ignoreModelContentChanged = false;
    }

    this.research(false);
    return edits.length;
  }

  onDidChangeBufferContent(): void {
    if (this.ignoreModelContentChanged || !this.state.isRevealed) {
      return;
    }
    this.clearResearchTimer();
    this.researchTimer = setTimeout(() => {
      this.researchTimer = null;
      if (!this.disposed && this.state.isRevealed) {
        this.research(false);
      }
    }, 120);
  }

  onDidChangeCursorPosition(position: Position): void {
    if (!this.state.isRevealed) {
      return;
    }
    this.decorations.setStartPosition(position);
  }

  /**
   * Executes a search against the buffer and updates decorations + state.
   * Returns any regex syntax error message, or null if valid.
   */
  research(moveCursor: boolean): string | null {
    const buffer = this.host.getBuffer();
    const scopes = this.state.searchScope;
    const searchString = this.state.searchString;

    if (!searchString) {
      this.decorations.set([], scopes);
      this.state.changeMatchInfo(0, 0, null);
      this.widget?.setRegexError(null);
      this.host.requestRender();
      return null;
    }

    const wordSeparators = this.state.wholeWord ? USUAL_WORD_SEPARATORS : null;
    const params = new SearchParams(
      searchString,
      this.state.isRegex,
      this.state.matchCase,
      wordSeparators
    );

    try {
      const parsed = params.parseSearchRequestOrThrow();
      if (!parsed) {
        this.decorations.set([], scopes);
        this.state.changeMatchInfo(0, 0, null);
        this.widget?.setRegexError(null);
        this.host.requestRender();
        return null;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Invalid regular expression';
      this.decorations.set([], scopes);
      this.state.changeMatchInfo(0, 0, null);
      this.widget?.setRegexError(msg);
      this.host.requestRender();
      return msg;
    }

    this.widget?.setRegexError(null);

    const searchRanges: Range[] =
      scopes && scopes.length > 0
        ? scopes
        : [new Range(1, 1, buffer.getLineCount(), buffer.getLineLength(buffer.getLineCount()) + 1)];

    const captureMatches = this.state.isRegex || this.state.preserveCase;
    const allMatches: FindMatch[] = [];

    for (const r of searchRanges) {
      const remaining = MATCHES_LIMIT - allMatches.length;
      if (remaining <= 0) break;
      const found = findMatches(buffer, params, r, captureMatches, remaining);
      for (const m of found) {
        allMatches.push(m);
      }
    }

    this.decorations.set(allMatches, scopes);

    if (allMatches.length === 0) {
      this.decorations.setCurrentMatch(null);
      this.state.changeMatchInfo(0, 0, null);
      this.host.requestRender();
      return null;
    }

    const startPos = this.decorations.getStartPosition();
    let targetMatch = this.decorations.matchAfterPosition(startPos);
    if (!targetMatch) {
      targetMatch = allMatches[0].range;
    }

    if (moveCursor) {
      this.selectMatch(targetMatch);
    } else {
      const matchPos = this.decorations.setCurrentMatch(targetMatch);
      this.state.changeMatchInfo(matchPos, allMatches.length, targetMatch);
      this.host.requestRender();
    }

    return null;
  }

  private selectMatch(range: Range): void {
    const matchPos = this.decorations.setCurrentMatch(range);
    this.state.changeMatchInfo(matchPos, this.decorations.getCount(), range);
    this.host.setSelection(
      new Selection(
        range.startLineNumber,
        range.startColumn,
        range.endLineNumber,
        range.endColumn
      )
    );
    this.host.revealRangeInCenter(range);
    this.host.requestRender();
  }

  private onStateChanged(e: FindReplaceStateChangedEvent): void {
    if (
      e.searchString ||
      e.isRegex ||
      e.wholeWord ||
      e.matchCase ||
      e.searchScope ||
      (e.isRevealed && this.state.isRevealed)
    ) {
      this.research(e.moveCursor);
    }
  }

  private clearResearchTimer(): void {
    if (this.researchTimer !== null) {
      clearTimeout(this.researchTimer);
      this.researchTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearResearchTimer();
    this.unsubscribeState();
    this.decorations.reset();
    this.widget?.dispose();
    this.state.dispose();
  }
}
