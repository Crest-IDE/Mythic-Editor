/**
 * Mythic Editor - Find/Replace State
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/find/browser/findState.ts
 */

import { Range } from '../model/Range';

export interface FindReplaceStateChangedEvent {
  moveCursor: boolean;
  updateHistory: boolean;
  searchString: boolean;
  replaceString: boolean;
  isRevealed: boolean;
  isReplaceRevealed: boolean;
  isRegex: boolean;
  wholeWord: boolean;
  matchCase: boolean;
  preserveCase: boolean;
  searchScope: boolean;
  matchesPosition: boolean;
  matchesCount: boolean;
  currentMatch: boolean;
  loop: boolean;
  isSearching: boolean;
}

export interface INewFindReplaceState {
  searchString?: string;
  replaceString?: string;
  isRevealed?: boolean;
  isReplaceRevealed?: boolean;
  isRegex?: boolean;
  wholeWord?: boolean;
  matchCase?: boolean;
  preserveCase?: boolean;
  searchScope?: Range[] | null;
  loop?: boolean;
  isSearching?: boolean;
}

export class FindReplaceState {
  private _searchString = '';
  private _replaceString = '';
  private _isRevealed = false;
  private _isReplaceRevealed = false;
  private _isRegex = false;
  private _wholeWord = false;
  private _matchCase = false;
  private _preserveCase = false;
  private _searchScope: Range[] | null = null;
  private _matchesPosition = 0;
  private _matchesCount = 0;
  private _currentMatch: Range | null = null;
  private _loop = true;
  private _isSearching = false;

  private listeners: Set<(e: FindReplaceStateChangedEvent) => void> = new Set();

  get searchString(): string { return this._searchString; }
  get replaceString(): string { return this._replaceString; }
  get isRevealed(): boolean { return this._isRevealed; }
  get isReplaceRevealed(): boolean { return this._isReplaceRevealed; }
  get isRegex(): boolean { return this._isRegex; }
  get wholeWord(): boolean { return this._wholeWord; }
  get matchCase(): boolean { return this._matchCase; }
  get preserveCase(): boolean { return this._preserveCase; }
  get searchScope(): Range[] | null { return this._searchScope; }
  get matchesPosition(): number { return this._matchesPosition; }
  get matchesCount(): number { return this._matchesCount; }
  get currentMatch(): Range | null { return this._currentMatch; }
  get loop(): boolean { return this._loop; }
  get isSearching(): boolean { return this._isSearching; }

  onFindReplaceStateChange(listener: (e: FindReplaceStateChangedEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  changeMatchInfo(matchesPosition: number, matchesCount: number, currentMatch: Range | null): void {
    const changeEvent: FindReplaceStateChangedEvent = {
      moveCursor: false,
      updateHistory: false,
      searchString: false,
      replaceString: false,
      isRevealed: false,
      isReplaceRevealed: false,
      isRegex: false,
      wholeWord: false,
      matchCase: false,
      preserveCase: false,
      searchScope: false,
      matchesPosition: false,
      matchesCount: false,
      currentMatch: false,
      loop: false,
      isSearching: false
    };

    let somethingChanged = false;

    if (matchesCount === 0) {
      matchesPosition = 0;
    }
    if (matchesPosition > matchesCount) {
      matchesPosition = matchesCount;
    }

    if (this._matchesPosition !== matchesPosition) {
      this._matchesPosition = matchesPosition;
      changeEvent.matchesPosition = true;
      somethingChanged = true;
    }

    if (this._matchesCount !== matchesCount) {
      this._matchesCount = matchesCount;
      changeEvent.matchesCount = true;
      somethingChanged = true;
    }

    if (currentMatch !== null && this._currentMatch !== null) {
      if (!this._currentMatch.equalsRange(currentMatch)) {
        this._currentMatch = currentMatch;
        changeEvent.currentMatch = true;
        somethingChanged = true;
      }
    } else if (currentMatch !== this._currentMatch) {
      this._currentMatch = currentMatch;
      changeEvent.currentMatch = true;
      somethingChanged = true;
    }

    if (somethingChanged) {
      this.emit(changeEvent);
    }
  }

  change(newState: INewFindReplaceState, moveCursor: boolean, updateHistory: boolean = true): void {
    const changeEvent: FindReplaceStateChangedEvent = {
      moveCursor,
      updateHistory,
      searchString: false,
      replaceString: false,
      isRevealed: false,
      isReplaceRevealed: false,
      isRegex: false,
      wholeWord: false,
      matchCase: false,
      preserveCase: false,
      searchScope: false,
      matchesPosition: false,
      matchesCount: false,
      currentMatch: false,
      loop: false,
      isSearching: false
    };

    let somethingChanged = false;

    if (newState.searchString !== undefined && this._searchString !== newState.searchString) {
      this._searchString = newState.searchString;
      changeEvent.searchString = true;
      somethingChanged = true;
    }
    if (newState.replaceString !== undefined && this._replaceString !== newState.replaceString) {
      this._replaceString = newState.replaceString;
      changeEvent.replaceString = true;
      somethingChanged = true;
    }
    if (newState.isRevealed !== undefined && this._isRevealed !== newState.isRevealed) {
      this._isRevealed = newState.isRevealed;
      changeEvent.isRevealed = true;
      somethingChanged = true;
    }
    if (newState.isReplaceRevealed !== undefined && this._isReplaceRevealed !== newState.isReplaceRevealed) {
      this._isReplaceRevealed = newState.isReplaceRevealed;
      changeEvent.isReplaceRevealed = true;
      somethingChanged = true;
    }
    if (newState.isRegex !== undefined && this._isRegex !== newState.isRegex) {
      this._isRegex = newState.isRegex;
      changeEvent.isRegex = true;
      somethingChanged = true;
    }
    if (newState.wholeWord !== undefined && this._wholeWord !== newState.wholeWord) {
      this._wholeWord = newState.wholeWord;
      changeEvent.wholeWord = true;
      somethingChanged = true;
    }
    if (newState.matchCase !== undefined && this._matchCase !== newState.matchCase) {
      this._matchCase = newState.matchCase;
      changeEvent.matchCase = true;
      somethingChanged = true;
    }
    if (newState.preserveCase !== undefined && this._preserveCase !== newState.preserveCase) {
      this._preserveCase = newState.preserveCase;
      changeEvent.preserveCase = true;
      somethingChanged = true;
    }
    if (newState.searchScope !== undefined) {
      const prev = this._searchScope;
      const next = newState.searchScope;
      const same =
        prev === next ||
        (prev !== null &&
          next !== null &&
          prev.length === next.length &&
          prev.every((r, idx) => r.equalsRange(next[idx])));
      if (!same) {
        this._searchScope = next;
        changeEvent.searchScope = true;
        somethingChanged = true;
      }
    }
    if (newState.loop !== undefined && this._loop !== newState.loop) {
      this._loop = newState.loop;
      changeEvent.loop = true;
      somethingChanged = true;
    }
    if (newState.isSearching !== undefined && this._isSearching !== newState.isSearching) {
      this._isSearching = newState.isSearching;
      changeEvent.isSearching = true;
      somethingChanged = true;
    }

    if (somethingChanged) {
      this.emit(changeEvent);
    }
  }

  private emit(e: FindReplaceStateChangedEvent): void {
    for (const listener of Array.from(this.listeners)) {
      listener(e);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}
