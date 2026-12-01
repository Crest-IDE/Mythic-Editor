/**
 * Mythic Editor - Suggest Model (Trigger Lifecycle, Cancellation & Refiltering)
 *
 * Ported from Microsoft VS Code (MIT License)
 * Reference: vs/editor/contrib/suggest/browser/suggestModel.ts
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { Position } from '../model/Position';
import { Selection } from '../model/Selection';
import { isPositionInCommentOrString, ITokenContextProvider } from './BuiltInProviders';
import {
  CancellationTokenSource,
  DisposableStore,
  IDisposable,
  SimpleEmitter
} from './CancellationToken';
import { CompletionModel, LineContext } from './CompletionModel';
import {
  CompletionProviderRegistry,
  CompletionTriggerKind,
  computeDefaultCompletionRange,
  ICompletionContext,
  ICompletionItem,
  ICompletionList,
  ICompletionProvider,
  ISuggestOptions,
  normalizeProviderResult,
  ResolvedCompletionItem
} from './CompletionTypes';

export const enum SuggestState {
  Idle = 0,
  Manual = 1,
  Auto = 2
}

export interface ISuggestTriggerOptions {
  readonly auto: boolean;
  readonly shy?: boolean;
  readonly retrigger?: boolean;
  readonly triggerKind?: CompletionTriggerKind;
  readonly triggerCharacter?: string;
  readonly providerFilter?: Set<ICompletionProvider>;
  readonly providerItemsToReuse?: ReadonlyMap<ICompletionProvider, ResolvedCompletionItem[]>;
}

export interface ITriggerEvent {
  readonly auto: boolean;
  readonly shy: boolean;
  readonly position: Position;
}

export interface ISuggestEvent {
  readonly completionModel: CompletionModel;
  readonly triggerOptions: ISuggestTriggerOptions;
  readonly isFrozen: boolean;
}

export interface ICancelEvent {
  readonly retrigger: boolean;
}

export interface ISuggestModelHost {
  getBuffer(): ITextBuffer;
  getSelection(): Selection;
  getLanguageId(): string;
  hasFocus(): boolean;
  isInSnippet(): boolean;
  getOptions(): ISuggestOptions;
  getWordAtPosition(pos: Position): { startColumn: number; endColumn: number; word: string } | null;
  getTokensProvider?(): ITokenContextProvider | null | undefined;
}

interface ICapturedLineContext {
  readonly lineNumber: number;
  readonly column: number;
  readonly leadingLineContent: string;
  readonly leadingWord: { startColumn: number; endColumn: number; word: string };
  readonly triggerOptions: ISuggestTriggerOptions;
}

function getLastSurrogateSafeChar(text: string): string {
  if (!text) {
    return '';
  }
  const len = text.length;
  const lastCode = text.charCodeAt(len - 1);
  if (len >= 2 && lastCode >= 0xDC00 && lastCode <= 0xDFFF) {
    const prevCode = text.charCodeAt(len - 2);
    if (prevCode >= 0xD800 && prevCode <= 0xDBFF) {
      return text.slice(len - 2);
    }
  }
  return text.charAt(len - 1);
}

function getLeadingWhitespace(line: string): string {
  const match = line.match(/^\s*/);
  return match ? match[0] : '';
}

export class SuggestModel implements IDisposable {
  private readonly _onDidTrigger = new SimpleEmitter<ITriggerEvent>();
  private readonly _onDidSuggest = new SimpleEmitter<ISuggestEvent>();
  private readonly _onDidCancel = new SimpleEmitter<ICancelEvent>();

  readonly onDidTrigger = this._onDidTrigger.event;
  readonly onDidSuggest = this._onDidSuggest.event;
  readonly onDidCancel = this._onDidCancel.event;

  private readonly _disposables = new DisposableStore();
  private readonly _completionDisposables = new DisposableStore();
  private readonly _supportsByTriggerCharacter = new Map<string, Set<ICompletionProvider>>();

  private _triggerState: ISuggestTriggerOptions | undefined;
  private _requestToken: CancellationTokenSource | undefined;
  private _context: ICapturedLineContext | undefined;
  private _completionModel: CompletionModel | undefined;
  private _requestedProviders: Set<ICompletionProvider> | undefined;
  private _quickSuggestTimer: ReturnType<typeof setTimeout> | undefined;
  private _isComposing = false;
  private _showedItems = false;
  private _closedWithoutMatch: { lineNumber: number; prefix: string } | undefined;
  private _lastSelection: Selection;

  constructor(
    private readonly _host: ISuggestModelHost,
    private readonly _registry: CompletionProviderRegistry
  ) {
    this._lastSelection = this._host.getSelection();
    this._rebuildTriggerCharacterMap();
    this._disposables.add(
      this._registry.onDidChange(() => {
        this._rebuildTriggerCharacterMap();
      })
    );
  }

  get state(): SuggestState {
    if (!this._triggerState) {
      return SuggestState.Idle;
    }
    return this._triggerState.auto ? SuggestState.Auto : SuggestState.Manual;
  }

  get completionModel(): CompletionModel | undefined {
    return this._completionModel;
  }

  get isComposing(): boolean {
    return this._isComposing;
  }

  refreshProviders(): void {
    this._rebuildTriggerCharacterMap();
  }

  private _rebuildTriggerCharacterMap(): void {
    this._supportsByTriggerCharacter.clear();
    const providers = this._registry.getProvidersForLanguage(this._host.getLanguageId());
    for (const provider of providers) {
      for (const ch of provider.triggerCharacters ?? []) {
        let set = this._supportsByTriggerCharacter.get(ch);
        if (!set) {
          set = new Set();
          this._supportsByTriggerCharacter.set(ch, set);
        }
        set.add(provider);
      }
    }
  }

  shouldAutoTrigger(): boolean {
    const options = this._host.getOptions();
    if (options.enabled === false || options.quickSuggestions === false) {
      return false;
    }
    const selection = this._host.getSelection();
    if (!selection.isEmpty()) {
      return false;
    }
    const pos = selection.getPosition();
    const word = this._host.getWordAtPosition(pos);
    if (!word) {
      return false;
    }
    if (word.endColumn !== pos.column && word.startColumn + 1 !== pos.column) {
      return false;
    }
    if (!Number.isNaN(Number(word.word))) {
      return false;
    }
    const tokensProvider = this._host.getTokensProvider?.();
    if (isPositionInCommentOrString(tokensProvider, pos)) {
      return false;
    }
    return true;
  }

  onDidType(text: string): void {
    this._lastSelection = this._host.getSelection();
    if (this._isComposing || this._host.getOptions().enabled === false) {
      return;
    }

    if (!this.shouldAutoTrigger() && this._triggerOnLastCharacter(text)) {
      return;
    }
    if (this._triggerState === undefined) {
      this._scheduleQuickSuggest();
    }
  }

  onDidChangeContent(source: 'type' | 'deleteLeft' | 'other' = 'type'): void {
    this._lastSelection = this._host.getSelection();
    if (this._isComposing || this._host.getOptions().enabled === false) {
      return;
    }

    if (this._triggerState !== undefined) {
      this._refilterCompletionItems(true);
      return;
    }

    if (source === 'deleteLeft') {
      this._reopenAfterDelete();
    }
  }

  onDidChangeCursorSelection(
    selection: Selection,
    reason: 'keyboard' | 'deleteLeft' | 'pointer' | 'other'
  ): void {
    const prevSelection = this._lastSelection;
    this._lastSelection = selection;

    if (!selection.isEmpty() || (reason !== 'keyboard' && reason !== 'deleteLeft')) {
      this._closedWithoutMatch = undefined;
      this.cancel();
      return;
    }

    if (this._triggerState !== undefined) {
      this._refilterCompletionItems(false);
    } else if (reason === 'deleteLeft') {
      this._reopenAfterDelete();
    } else if (
      prevSelection.isEmpty() &&
      prevSelection.getPosition().lineNumber === selection.getPosition().lineNumber
    ) {
      this._closedWithoutMatch = undefined;
    }
  }

  onDidCompositionStart(): void {
    this._isComposing = true;
    this._clearQuickSuggestTimer();
  }

  onDidCompositionEnd(): void {
    this._isComposing = false;
    if (this._host.getOptions().enabled === false) {
      return;
    }
    const pos = this._host.getSelection().getPosition();
    const leading = this._host
      .getBuffer()
      .getLineContent(pos.lineNumber)
      .slice(0, Math.max(0, pos.column - 1));

    if (this._triggerState !== undefined) {
      this._refilterCompletionItems(true);
    } else if (!this._triggerOnLastCharacter(leading)) {
      this._scheduleQuickSuggest();
    }
  }

  trigger(options: ISuggestTriggerOptions): void {
    if (this._host.getOptions().enabled === false) {
      return;
    }
    const selection = this._host.getSelection();
    if (!selection.isEmpty()) {
      this.cancel();
      return;
    }

    this._clearQuickSuggestTimer();
    this.cancel(Boolean(options.retrigger));

    const pos = selection.getPosition().clone();
    const ctx = this._captureLineContext(pos, options);
    this._context = ctx;
    if (!options.retrigger) {
      this._showedItems = false;
    }
    this._triggerState = options;
    this._onDidTrigger.fire({
      auto: options.auto,
      shy: options.shy ?? false,
      position: pos
    });

    const buffer = this._host.getBuffer();
    const languageId = this._host.getLanguageId();
    const rawGroups = this._registry.getOrderedProviderGroups(languageId);
    const activeProviders: ICompletionProvider[] = [];
    const providerGroups: ICompletionProvider[][] = [];

    for (const group of rawGroups) {
      const filtered = options.providerFilter
        ? group.filter(p => options.providerFilter!.has(p) || options.providerItemsToReuse?.has(p))
        : group;
      if (filtered.length > 0) {
        providerGroups.push(filtered);
        activeProviders.push(...filtered);
      }
    }

    if (activeProviders.length === 0 && !options.providerItemsToReuse?.size) {
      this.cancel();
      return;
    }

    if (!options.retrigger) {
      this._requestedProviders = new Set(activeProviders);
    } else if (this._requestedProviders) {
      for (const p of activeProviders) {
        this._requestedProviders.add(p);
      }
    }

    const requestToken = new CancellationTokenSource();
    this._requestToken = requestToken;
    const token = requestToken.token;

    const suggestCtx: ICompletionContext = options.triggerCharacter
      ? {
          triggerKind: options.triggerKind ?? CompletionTriggerKind.TriggerCharacter,
          triggerCharacter: options.triggerCharacter
        }
      : {
          triggerKind: options.triggerKind ?? CompletionTriggerKind.Invoke
        };

    const wordBounds = this._host.getWordAtPosition(pos);
    const defaultRange = computeDefaultCompletionRange(buffer, pos, wordBounds);
    const collected: ResolvedCompletionItem[] = [];
    const listsToDispose: ICompletionList[] = [];

    if (options.providerItemsToReuse) {
      for (const [provider, reused] of options.providerItemsToReuse) {
        if (!options.providerFilter || !options.providerFilter.has(provider)) {
          collected.push(...reused);
        }
      }
    }

    const runGroups = async (): Promise<void> => {
      for (const group of providerGroups) {
        let didAddResult = false;
        await Promise.all(
          group.map(async provider => {
            if (token.isCancellationRequested) {
              return;
            }
            if (
              options.providerItemsToReuse?.has(provider) &&
              (!options.providerFilter || !options.providerFilter.has(provider))
            ) {
              const reused = options.providerItemsToReuse.get(provider)!;
              didAddResult = didAddResult || reused.length > 0;
              return;
            }
            try {
              const raw = await provider.provideCompletionItems(buffer, pos, suggestCtx, token);
              if (token.isCancellationRequested) {
                return;
              }
              const list = normalizeProviderResult(raw);
              if (!list) {
                return;
              }
              if (typeof list.dispose === 'function') {
                listsToDispose.push(list);
              }
              for (const item of list.suggestions) {
                const itemWithRange: ICompletionItem = item.range
                  ? item
                  : { ...item, range: defaultRange };
                collected.push(new ResolvedCompletionItem(pos, itemWithRange, list, provider));
                didAddResult = true;
              }
            } catch {
              // Provider failure should never break other providers
            }
          })
        );
        if (didAddResult || token.isCancellationRequested) {
          break;
        }
      }
    };

    void runGroups().then(() => {
      if (this._requestToken === requestToken) {
        requestToken.dispose();
        this._requestToken = undefined;
      }

      if (token.isCancellationRequested || this._triggerState === undefined) {
        for (const list of listsToDispose) {
          list.dispose?.();
        }
        return;
      }

      for (const list of listsToDispose) {
        this._completionDisposables.add({ dispose: () => list.dispose?.() });
      }

      const opts = this._host.getOptions();
      const sorted = collected.sort((a, b) => {
        const stA = a.sortTextLow ?? a.labelLow;
        const stB = b.sortTextLow ?? b.labelLow;
        if (stA < stB) return -1;
        if (stA > stB) return 1;
        return (a.completion.kind ?? 0) - (b.completion.kind ?? 0);
      });

      const currentPos = this._host.getSelection().getPosition();
      const nowCtx = this._captureLineContext(currentPos, options);

      this._completionModel = new CompletionModel(sorted, this._context!.column, new LineContext(
        nowCtx.leadingLineContent,
        nowCtx.column - this._context!.column
      ), {
        snippetSuggestions: opts.snippetSuggestions ?? 'inline',
        filterGraceful: opts.filterGraceful,
        matchOnWordStartOnly: opts.matchOnWordStartOnly,
        localityBonus: opts.localityBonus
      });

      this._onNewContext(nowCtx, false);
    });
  }

  cancel(retrigger = false): void {
    this._clearQuickSuggestTimer();
    this._closedWithoutMatch = undefined;
    this._completionDisposables.clear();

    if (this._triggerState !== undefined) {
      this._requestToken?.cancel();
      this._requestToken?.dispose();
      this._requestToken = undefined;
      this._triggerState = undefined;
      this._completionModel = undefined;
      this._context = undefined;
      this._onDidCancel.fire({ retrigger });
    }
  }

  dispose(): void {
    this.cancel();
    this._disposables.dispose();
    this._onDidTrigger.dispose();
    this._onDidSuggest.dispose();
    this._onDidCancel.dispose();
  }

  private _clearQuickSuggestTimer(): void {
    if (this._quickSuggestTimer !== undefined) {
      clearTimeout(this._quickSuggestTimer);
      this._quickSuggestTimer = undefined;
    }
  }

  private _scheduleQuickSuggest(): void {
    const opts = this._host.getOptions();
    if (opts.enabled === false || opts.quickSuggestions === false) {
      return;
    }
    if (opts.snippetsPreventQuickSuggestions && this._host.isInSnippet()) {
      return;
    }

    this.cancel();
    this._clearQuickSuggestTimer();
    const delay = opts.quickSuggestionsDelay ?? 10;

    const run = (): void => {
      this._quickSuggestTimer = undefined;
      if (this._triggerState !== undefined || this._isComposing || !this._host.hasFocus()) {
        return;
      }
      if (!this.shouldAutoTrigger()) {
        return;
      }
      if (this._registry.getProvidersForLanguage(this._host.getLanguageId()).length === 0) {
        return;
      }
      this.trigger({ auto: true, triggerKind: CompletionTriggerKind.Invoke });
    };

    if (delay <= 0) {
      run();
    } else {
      this._quickSuggestTimer = setTimeout(run, delay);
    }
  }

  private _triggerOnLastCharacter(text: string): boolean {
    if (!text) {
      return false;
    }
    const lastChar = getLastSurrogateSafeChar(text);
    const supports = this._supportsByTriggerCharacter.get(lastChar);
    if (!supports || supports.size === 0) {
      return false;
    }

    const providerItemsToReuse = new Map<ICompletionProvider, ResolvedCompletionItem[]>();
    if (this._completionModel) {
      for (const [provider, items] of this._completionModel.getItemsByProvider()) {
        if (!supports.has(provider)) {
          providerItemsToReuse.set(provider, items);
        }
      }
    }

    this.trigger({
      auto: true,
      triggerKind: CompletionTriggerKind.TriggerCharacter,
      triggerCharacter: lastChar,
      retrigger: Boolean(this._completionModel),
      providerFilter: supports,
      providerItemsToReuse
    });
    return true;
  }

  private _refilterCompletionItems(contentChanged: boolean): void {
    if (!this._context) {
      return;
    }
    const selection = this._host.getSelection();
    if (!selection.isEmpty()) {
      this.cancel();
      return;
    }
    const ctx = this._captureLineContext(selection.getPosition(), this._context.triggerOptions);
    this._onNewContext(ctx, contentChanged);
  }

  private _onNewContext(ctx: ICapturedLineContext, contentChanged: boolean): void {
    if (!this._context) {
      return;
    }

    if (ctx.lineNumber !== this._context.lineNumber) {
      this.cancel();
      return;
    }

    if (getLeadingWhitespace(ctx.leadingLineContent) !== getLeadingWhitespace(this._context.leadingLineContent)) {
      this.cancel();
      return;
    }

    if (ctx.column < this._context.column) {
      if (ctx.leadingWord.word) {
        this.trigger({ auto: this._context.triggerOptions.auto, retrigger: true });
      } else if (!contentChanged || !this._reopenOnTriggerCharacter(ctx)) {
        this.cancel();
      }
      return;
    }

    if (!this._completionModel) {
      return;
    }

    if (ctx.leadingWord.word.length !== 0 && ctx.leadingWord.startColumn > this._context.leadingWord.startColumn) {
      if (this.shouldAutoTrigger() && this._context) {
        this.trigger({
          auto: this._context.triggerOptions.auto,
          retrigger: true,
          providerItemsToReuse: this._completionModel.getItemsByProvider()
        });
      }
      return;
    }

    const incompleteProviders = this._completionModel.getIncompleteProviders();
    if (ctx.column > this._context.column && incompleteProviders.size > 0 && ctx.leadingWord.word.length !== 0) {
      const providerItemsToReuse = new Map<ICompletionProvider, ResolvedCompletionItem[]>();
      for (const [provider, items] of this._completionModel.getItemsByProvider()) {
        if (!incompleteProviders.has(provider)) {
          providerItemsToReuse.set(provider, items);
        }
      }
      this.trigger({
        auto: this._context.triggerOptions.auto,
        triggerKind: CompletionTriggerKind.TriggerForIncompleteCompletions,
        retrigger: true,
        providerFilter: incompleteProviders,
        providerItemsToReuse
      });
      return;
    }

    const oldLineContext = this._completionModel.lineContext;
    let isFrozen = false;

    this._completionModel.lineContext = new LineContext(
      ctx.leadingLineContent,
      ctx.column - this._context.column
    );

    if (this._completionModel.items.length === 0) {
      if (!this._context.triggerOptions.auto) {
        this._completionModel.lineContext = oldLineContext;
        isFrozen = this._completionModel.items.length > 0;
        if (isFrozen && ctx.leadingWord.word.length === 0) {
          this.cancel();
          return;
        }
      } else {
        const hadShown = this._showedItems;
        const reopen = Boolean(this._host.getOptions().reopenOnDelete);
        this.cancel();
        if (hadShown && reopen) {
          const splitAt = ctx.leadingLineContent.search(/\S*\s*$/);
          this._closedWithoutMatch = {
            lineNumber: ctx.lineNumber,
            prefix: splitAt >= 0 ? ctx.leadingLineContent.slice(0, splitAt) : ctx.leadingLineContent
          };
        }
        return;
      }
    }

    if (this._completionModel.items.length > 0) {
      this._showedItems = true;
    }

    this._onDidSuggest.fire({
      completionModel: this._completionModel,
      triggerOptions: ctx.triggerOptions,
      isFrozen
    });
  }

  private _reopenAfterDelete(): void {
    const closed = this._closedWithoutMatch;
    this._closedWithoutMatch = undefined;
    if (!closed || !this._host.getOptions().reopenOnDelete) {
      return;
    }
    const pos = this._host.getSelection().getPosition();
    const ctx = this._captureLineContext(pos, { auto: true });
    const tail = ctx.leadingLineContent.slice(closed.prefix.length);
    if (
      ctx.lineNumber !== closed.lineNumber ||
      !ctx.leadingLineContent.startsWith(closed.prefix) ||
      !tail ||
      /\s/.test(tail)
    ) {
      return;
    }
    if (!ctx.leadingWord.word) {
      this._reopenOnTriggerCharacter(ctx);
    } else if (this.shouldAutoTrigger()) {
      this.trigger({
        auto: true,
        retrigger: true,
        providerFilter: this._requestedProviders
      });
    }
  }

  private _reopenOnTriggerCharacter(ctx: ICapturedLineContext): boolean {
    return this._triggerOnLastCharacter(ctx.leadingLineContent);
  }

  private _captureLineContext(pos: Position, triggerOptions: ISuggestTriggerOptions): ICapturedLineContext {
    const lineContent = this._host.getBuffer().getLineContent(pos.lineNumber);
    const leadingLineContent = lineContent.slice(0, Math.max(0, pos.column - 1));
    const bounds = this._host.getWordAtPosition(pos);
    const leadingWord = bounds
      ? {
          startColumn: bounds.startColumn,
          endColumn: pos.column,
          word: lineContent.slice(bounds.startColumn - 1, Math.max(bounds.startColumn - 1, pos.column - 1))
        }
      : { startColumn: pos.column, endColumn: pos.column, word: '' };

    return {
      lineNumber: pos.lineNumber,
      column: pos.column,
      leadingLineContent,
      leadingWord,
      triggerOptions
    };
  }
}
