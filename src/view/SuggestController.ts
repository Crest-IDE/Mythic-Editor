/**
 * Mythic Editor - Suggest Controller
 *
 * Ported from Microsoft VS Code (MIT License)
 * Reference: vs/editor/contrib/suggest/browser/suggestController.ts
 */

import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { Position } from '../core/model/Position';
import { Range } from '../core/model/Range';
import { Selection } from '../core/model/Selection';
import {
  ITokenContextProvider,
  WordCompletionProvider
} from '../core/suggest/BuiltInProviders';
import {
  CancellationTokenSource,
  DisposableStore,
  IDisposable
} from '../core/suggest/CancellationToken';
import {
  CompletionProviderRegistry,
  CompletionTriggerKind,
  ICompletionProvider,
  InsertTextRule,
  ISuggestOptions,
  ResolvedCompletionItem
} from '../core/suggest/CompletionTypes';
import { SnippetSession } from '../core/suggest/SnippetSession';
import { SuggestMemory } from '../core/suggest/SuggestMemory';
import { SuggestModel, SuggestState } from '../core/suggest/SuggestModel';
import { ISuggestFontInfo, ViewSuggestWidget } from './ViewSuggestWidget';

export interface ITransactionalEditItem {
  range: Range;
  text: string;
}

export interface IEditorSuggestHost {
  getBuffer(): ITextBuffer;
  getSelection(): Selection;
  getLanguageId(): string;
  hasFocus(): boolean;
  getOptions(): ISuggestOptions;
  getWordAtPosition(pos: Position): { startColumn: number; endColumn: number; word: string } | null;
  getTokensProvider?(): ITokenContextProvider | null | undefined;
  getScrolledVisiblePosition(pos: Position): { top: number; left: number; height: number } | null;
  getViewportBounds(): { width: number; height: number };
  getFontInfo?(): ISuggestFontInfo;
  getIndentationSettings(): { tabSize: number; insertSpaces: boolean };
  setSelection(selection: Selection, origin?: 'navigation' | 'edit'): void;
  applyTransactionalEdit(
    edits: ITransactionalEditItem[],
    finalSelection: Selection,
    undoStopBefore: boolean,
    undoStopAfter: boolean
  ): number[];
}

export class SuggestController implements IDisposable {
  readonly registry = new CompletionProviderRegistry();
  readonly memory: SuggestMemory;
  readonly snippetSession = new SnippetSession();
  readonly model: SuggestModel;
  readonly widget: ViewSuggestWidget | null;

  private readonly _disposables = new DisposableStore();
  private _wordProviderRegistration: IDisposable | null = null;
  private _resolveToken: CancellationTokenSource | undefined;
  private _asyncEditsToken: CancellationTokenSource | undefined;
  private _isApplyingMirror = false;
  private _isFrozen = false;

  constructor(
    private readonly _host: IEditorSuggestHost,
    rootElement?: HTMLElement
  ) {
    const initialOpts = this._host.getOptions();
    this.memory = new SuggestMemory(initialOpts.suggestMemory ?? 'first');

    this.model = new SuggestModel(
      {
        getBuffer: () => this._host.getBuffer(),
        getSelection: () => this._host.getSelection(),
        getLanguageId: () => this._host.getLanguageId(),
        hasFocus: () => this._host.hasFocus(),
        isInSnippet: () => this.snippetSession.isActive,
        getOptions: () => this._host.getOptions(),
        getWordAtPosition: pos => this._host.getWordAtPosition(pos),
        getTokensProvider: () => this._host.getTokensProvider?.()
      },
      this.registry
    );

    this.widget = rootElement
      ? new ViewSuggestWidget(rootElement, {
          getScrolledVisiblePosition: pos => this._host.getScrolledVisiblePosition(pos),
          getViewportBounds: () => this._host.getViewportBounds(),
          getFontInfo: this._host.getFontInfo ? () => this._host.getFontInfo!() : undefined,
          getSuggestOptions: () => this._host.getOptions()
        })
      : null;

    this._syncBuiltInProviders();
    this._bindEvents();
  }

  get isSuggestWidgetVisible(): boolean {
    return this.widget ? this.widget.isVisible : Boolean(this.model.completionModel?.items.length);
  }

  get isInSnippet(): boolean {
    return this.snippetSession.isActive;
  }

  registerCompletionProvider(
    provider: ICompletionProvider,
    languageIds: string[] | string = '*'
  ): IDisposable {
    return this.registry.register(languageIds, provider);
  }

  refreshOptions(): void {
    const opts = this._host.getOptions();
    this.memory.setMode(opts.suggestMemory ?? 'first');
    this._syncBuiltInProviders();
    this.model.refreshProviders();
    this.widget?.refreshOptions();
  }

  onWillType(text: string): void {
    if (!text || !this.isSuggestWidgetVisible || this._isFrozen || this.model.state === SuggestState.Idle) {
      return;
    }
    if (this._host.getOptions().acceptSuggestionOnCommitCharacter === false) {
      return;
    }
    const items = this.model.completionModel?.items;
    if (!items || items.length === 0) {
      return;
    }
    const idx = this.widget ? this.widget.focusedIndex : 0;
    const item = items[idx];
    const commitChars = item?.completion.commitCharacters;
    if (!commitChars || commitChars.length === 0) {
      return;
    }
    const ch = text.charAt(text.length - 1);
    if (commitChars.includes(ch)) {
      this.acceptSuggestion(idx);
    }
  }

  onDidLanguageChange(): void {
    this.cancelSuggest();
    this.snippetSession.cancel();
    this.model.refreshProviders();
  }

  onDidBufferChange(): void {
    this.cancelSuggest();
    this.snippetSession.cancel();
  }

  onDidType(text: string): void {
    this.model.onDidType(text);
  }

  onDidBufferEdit(
    editOffset: number,
    oldLength: number,
    newLength: number,
    source: 'type' | 'deleteLeft' | 'other' = 'type'
  ): void {
    if (!this._isApplyingMirror && this.snippetSession.isActive) {
      const buffer = this._host.getBuffer();
      const mirrors = this.snippetSession.onBufferEdit(editOffset, oldLength, newLength, buffer);
      if (mirrors.length > 0) {
        this._isApplyingMirror = true;
        try {
          const activeSelection =
            this.snippetSession.getActiveSelection(buffer) ?? this._host.getSelection();
          const mirrorEdits: ITransactionalEditItem[] = mirrors.map(m => {
            const start = buffer.getPositionAt(m.offset);
            const end = buffer.getPositionAt(m.offset + m.oldText.length);
            return {
              range: new Range(start.lineNumber, start.column, end.lineNumber, end.column),
              text: m.newText
            };
          });
          this._host.applyTransactionalEdit(mirrorEdits, activeSelection, false, false);
        } finally {
          this._isApplyingMirror = false;
        }
      }
    }

    this.model.onDidChangeContent(source);
  }

  onDidChangeSelection(
    selection: Selection,
    reason: 'keyboard' | 'deleteLeft' | 'pointer' | 'other'
  ): void {
    if (this.snippetSession.isActive && reason === 'pointer') {
      const offset = this._host.getBuffer().getOffsetAt(selection.getPosition());
      if (!this.snippetSession.isOffsetInSnippet(offset)) {
        this.snippetSession.cancel();
      }
    }
    this.model.onDidChangeCursorSelection(selection, reason);
  }

  onDidCompositionStart(): void {
    this.model.onDidCompositionStart();
  }

  onDidCompositionEnd(): void {
    this.model.onDidCompositionEnd();
  }

  onDidScroll(): void {
    this.widget?.reposition();
  }

  onDidBlur(): void {
    this.cancelSuggest();
  }

  triggerSuggest(triggerCharacter?: string): void {
    if (this._host.getOptions().enabled === false) {
      return;
    }
    if (triggerCharacter) {
      this.model.trigger({
        auto: false,
        triggerKind: CompletionTriggerKind.TriggerCharacter,
        triggerCharacter
      });
    } else {
      this.model.trigger({
        auto: false,
        triggerKind: CompletionTriggerKind.Invoke
      });
    }
  }

  cancelSuggest(): void {
    this._resolveToken?.cancel();
    this._resolveToken?.dispose();
    this._resolveToken = undefined;
    this.model.cancel();
    this.widget?.hide();
  }

  insertSnippet(template: string): void {
    const buffer = this._host.getBuffer();
    const selection = this._host.getSelection();
    const pos = selection.getPosition();
    const lineContent = buffer.getLineContent(pos.lineNumber);
    const indentMatch = lineContent.match(/^\s*/);
    const lineIndent = indentMatch ? indentMatch[0] : '';
    const { tabSize, insertSpaces } = this._host.getIndentationSettings();
    const indentUnit = insertSpaces ? ' '.repeat(tabSize) : '\t';

    const prepared = this.snippetSession.prepareInsert(
      template,
      lineIndent,
      indentUnit,
      buffer.getEOL()
    );

    const replaceRange = new Range(
      selection.startLineNumber,
      selection.startColumn,
      selection.endLineNumber,
      selection.endColumn
    );
    const startOffsets = this._host.applyTransactionalEdit(
      [{ range: replaceRange, text: prepared.text }],
      selection,
      true,
      true
    );
    const baseOffset = startOffsets[0] ?? buffer.getOffsetAt(replaceRange.getStartPosition());
    const finalSelection = this.snippetSession.activate(baseOffset, prepared, this._host.getBuffer());
    this._host.setSelection(finalSelection, 'edit');
  }

  acceptSuggestion(index?: number): boolean {
    const completionModel = this.model.completionModel;
    if (!completionModel || completionModel.items.length === 0) {
      return false;
    }

    const targetIndex =
      index !== undefined ? index : (this.widget ? this.widget.focusedIndex : 0);
    const item = completionModel.items[targetIndex];
    if (!item) {
      return false;
    }

    const buffer = this._host.getBuffer();
    const cursorPos = this._host.getSelection().getPosition();
    const insertMode = this._host.getOptions().insertMode ?? 'insert';

    // Compute overwrite deltas before applying additionalTextEdits (VS Code pattern)
    const overwriteBefore = Math.max(0, item.position.column - item.editStart.column);
    const editEnd = insertMode === 'replace' ? item.editReplaceEnd : item.editInsertEnd;
    const overwriteAfter = Math.max(0, editEnd.column - item.position.column);
    const deltaFromTrigger = Math.max(0, cursorPos.column - item.position.column);

    const replaceStartCol = Math.max(1, cursorPos.column - overwriteBefore - deltaFromTrigger);
    const replaceEndCol = Math.min(
      buffer.getLineLength(cursorPos.lineNumber) + 1,
      cursorPos.column + overwriteAfter
    );
    const mainRange = new Range(
      cursorPos.lineNumber,
      replaceStartCol,
      cursorPos.lineNumber,
      replaceEndCol
    );

    const leadingWord = item.word ?? '';
    this.memory.memorize(this._host.getLanguageId(), leadingWord, item);
    this.cancelSuggest();

    const isSnippet = Boolean(
      item.completion.insertTextRules &&
        (item.completion.insertTextRules & InsertTextRule.InsertAsSnippet) !== 0
    );

    const lineContent = buffer.getLineContent(cursorPos.lineNumber);
    const indentMatch = lineContent.match(/^\s*/);
    const lineIndent = indentMatch ? indentMatch[0] : '';
    const { tabSize, insertSpaces } = this._host.getIndentationSettings();
    const indentUnit = insertSpaces ? ' '.repeat(tabSize) : '\t';

    const preparedSnippet = isSnippet
      ? this.snippetSession.prepareInsert(item.insertText, lineIndent, indentUnit, buffer.getEOL())
      : null;
    const mainText = preparedSnippet ? preparedSnippet.text : item.insertText;

    const edits: ITransactionalEditItem[] = [];
    if (Array.isArray(item.completion.additionalTextEdits)) {
      for (const addEdit of item.completion.additionalTextEdits) {
        let range = Range.lift(addEdit.range);
        if (!range) {
          continue;
        }
        if (
          range.startLineNumber === item.position.lineNumber &&
          range.startColumn > item.position.column
        ) {
          const colDelta = cursorPos.column - item.position.column;
          const endColDelta = range.startLineNumber === range.endLineNumber ? colDelta : 0;
          range = new Range(
            range.startLineNumber,
            range.startColumn + colDelta,
            range.endLineNumber,
            range.endColumn + endColDelta
          );
        }
        edits.push({ range, text: addEdit.text });
      }
    }

    const mainEditEntry: ITransactionalEditItem = { range: mainRange, text: mainText };
    edits.push(mainEditEntry);

    // Sort edits top-down so offsets/deltas remain consistent in EditStack
    edits.sort((a, b) => {
      if (a.range.startLineNumber !== b.range.startLineNumber) {
        return a.range.startLineNumber - b.range.startLineNumber;
      }
      return a.range.startColumn - b.range.startColumn;
    });
    const mainEditIdx = edits.indexOf(mainEditEntry);

    const placeholderSelection = Selection.fromPositions(cursorPos, cursorPos);
    const appliedOffsets = this._host.applyTransactionalEdit(
      edits,
      placeholderSelection,
      true,
      true
    );
    const mainStartOffset =
      appliedOffsets[mainEditIdx] ?? this._host.getBuffer().getOffsetAt(mainRange.getStartPosition());

    let finalSelection: Selection;
    const updatedBuffer = this._host.getBuffer();
    if (preparedSnippet) {
      finalSelection = this.snippetSession.activate(mainStartOffset, preparedSnippet, updatedBuffer);
    } else {
      const endPos = updatedBuffer.getPositionAt(mainStartOffset + mainText.length);
      finalSelection = Selection.fromPositions(endPos, endPos);
    }
    this._host.setSelection(finalSelection, 'edit');

    // VS Code pattern: if item wasn't resolved yet, resolve asynchronously to apply lazy additionalTextEdits
    if (!item.isResolved && !Array.isArray(item.completion.additionalTextEdits)) {
      this._asyncEditsToken?.cancel();
      this._asyncEditsToken?.dispose();
      const asyncCts = new CancellationTokenSource();
      this._asyncEditsToken = asyncCts;
      const acceptedAnchorOffset = mainStartOffset;

      void item.resolve(asyncCts.token).then(() => {
        if (this._asyncEditsToken === asyncCts) {
          asyncCts.dispose();
          this._asyncEditsToken = undefined;
        }
        const lazyEdits = item.completion.additionalTextEdits;
        if (
          asyncCts.token.isCancellationRequested ||
          !Array.isArray(lazyEdits) ||
          lazyEdits.length === 0
        ) {
          return;
        }
        const currentBuf = this._host.getBuffer();
        const anchorPos = currentBuf.getPositionAt(acceptedAnchorOffset);
        if (
          lazyEdits.some(e => {
            const r = Range.lift(e.range);
            return (
              r !== null &&
              (r.startLineNumber > anchorPos.lineNumber ||
                (r.startLineNumber === anchorPos.lineNumber && r.startColumn > anchorPos.column))
            );
          })
        ) {
          return;
        }

        const mapped: ITransactionalEditItem[] = [];
        for (const e of lazyEdits) {
          const r = Range.lift(e.range);
          if (r) {
            mapped.push({ range: r, text: e.text });
          }
        }
        if (mapped.length === 0) {
          return;
        }
        const curSel = this._host.getSelection();
        this._host.applyTransactionalEdit(mapped, curSel, true, true);
      });
    }

    return true;
  }

  handleEnter(): boolean {
    if (!this.isSuggestWidgetVisible) {
      return false;
    }
    if (!this._shouldAcceptOnEnter()) {
      this.cancelSuggest();
      return false;
    }
    return this.acceptSuggestion();
  }

  handleKeyDown(e: KeyboardEvent): boolean {
    if ((e.ctrlKey || e.metaKey) && (e.key === ' ' || e.code === 'Space')) {
      e.preventDefault();
      if (this.isSuggestWidgetVisible && this.widget) {
        this.widget.toggleDetails();
      } else {
        this.triggerSuggest();
      }
      return true;
    }

    if (this.isSuggestWidgetVisible) {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          this.widget?.selectNext();
          return true;
        case 'ArrowUp':
          e.preventDefault();
          this.widget?.selectPrev();
          return true;
        case 'PageDown':
          e.preventDefault();
          this.widget?.selectNextPage();
          return true;
        case 'PageUp':
          e.preventDefault();
          this.widget?.selectPrevPage();
          return true;
        case 'Escape':
          e.preventDefault();
          this.cancelSuggest();
          return true;
        case 'Tab':
          e.preventDefault();
          return this.acceptSuggestion();
        case 'Enter':
          if (this._shouldAcceptOnEnter()) {
            e.preventDefault();
            return this.acceptSuggestion();
          }
          this.cancelSuggest();
          return false;
      }
    }

    if (this.snippetSession.isActive) {
      if (e.key === 'Tab') {
        e.preventDefault();
        const sel = e.shiftKey
          ? this.snippetSession.prevTabStop(this._host.getBuffer())
          : this.snippetSession.nextTabStop(this._host.getBuffer());
        if (sel) {
          this._host.setSelection(sel);
        }
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.snippetSession.cancel();
        return true;
      }
    }

    return false;
  }

  dispose(): void {
    this.cancelSuggest();
    this._asyncEditsToken?.cancel();
    this._asyncEditsToken?.dispose();
    this._asyncEditsToken = undefined;
    this.snippetSession.cancel();
    this._wordProviderRegistration?.dispose();
    this._disposables.dispose();
    this.model.dispose();
    this.widget?.dispose();
    this.registry.dispose();
  }

  private _shouldAcceptOnEnter(): boolean {
    const mode = this._host.getOptions().acceptSuggestionOnEnter ?? 'on';
    if (mode === 'off') {
      return false;
    }
    if (mode === 'on') {
      return true;
    }
    // 'smart': accept if it actually changes text or is a snippet
    const model = this.model.completionModel;
    if (!model || model.items.length === 0) {
      return false;
    }
    const idx = this.widget ? this.widget.focusedIndex : 0;
    const item = model.items[idx];
    if (!item) {
      return false;
    }
    if (
      item.completion.insertTextRules &&
      (item.completion.insertTextRules & InsertTextRule.InsertAsSnippet) !== 0
    ) {
      return true;
    }
    const pos = this._host.getSelection().getPosition();
    const wordBounds = this._host.getWordAtPosition(pos);
    const typed = wordBounds?.word ?? '';
    return item.insertText !== typed;
  }

  private _syncBuiltInProviders(): void {
    const opts = this._host.getOptions();
    const enableWords = opts.wordBasedSuggestions !== false;

    const contextSource = {
      getLanguageId: () => this._host.getLanguageId(),
      getTokensProvider: () => this._host.getTokensProvider?.()
    };

    if (enableWords && !this._wordProviderRegistration) {
      this._wordProviderRegistration = this.registry.register(
        '*',
        new WordCompletionProvider(contextSource)
      );
    } else if (!enableWords && this._wordProviderRegistration) {
      this._wordProviderRegistration.dispose();
      this._wordProviderRegistration = null;
    }
  }

  private _bindEvents(): void {
    this._disposables.add(
      this.model.onDidSuggest(event => {
        this._isFrozen = event.isFrozen;
        const items = event.completionModel.items;
        if (items.length === 0) {
          this.widget?.hide();
          return;
        }
        const pos = this._host.getSelection().getPosition();
        const leadingWord = items[0].word ?? '';
        const selectedIndex = this.memory.select(this._host.getLanguageId(), leadingWord, items);
        if (this.widget) {
          if (this.widget.isVisible) {
            this.widget.updateItems(items, selectedIndex, pos);
          } else {
            this.widget.show(items, selectedIndex, pos);
          }
        }
        this._resolveFocusedItem(items[selectedIndex]);
      })
    );

    this._disposables.add(
      this.model.onDidCancel(e => {
        if (!e.retrigger) {
          this._isFrozen = false;
          this._resolveToken?.cancel();
          this._resolveToken?.dispose();
          this._resolveToken = undefined;
          this.widget?.hide();
        }
      })
    );

    if (this.widget) {
      this._disposables.add(
        this.widget.onDidSelect(index => {
          this.acceptSuggestion(index);
        })
      );

      this._disposables.add(
        this.widget.onDidFocus(index => {
          const item = this.model.completionModel?.items[index];
          this._resolveFocusedItem(item);
        })
      );
    }
  }

  private _resolveFocusedItem(item: ResolvedCompletionItem | undefined): void {
    this._resolveToken?.cancel();
    this._resolveToken?.dispose();
    this._resolveToken = undefined;

    if (!item || item.isResolved) {
      return;
    }

    const cts = new CancellationTokenSource();
    this._resolveToken = cts;
    void item.resolve(cts.token).then(() => {
      if (cts.token.isCancellationRequested || !this.widget?.isVisible) {
        return;
      }
      const focused = this.model.completionModel?.items[this.widget.focusedIndex];
      if (focused === item) {
        this.widget.updateFocusedDetails(item);
      }
    });
  }
}
