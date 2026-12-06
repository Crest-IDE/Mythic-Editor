/**
 * Mythic Editor - Completion Provider API & Types
 *
 * Grounded in VS Code:
 * - vs/editor/common/languages.ts (CompletionItem, CompletionList, CompletionItemProvider)
 * - vs/editor/contrib/suggest/browser/suggest.ts (CompletionItem wrapper & provideSuggestionItems)
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { Position } from '../model/Position';
import { IRange, Range } from '../model/Range';
import { ICancellationToken, IDisposable, SimpleEmitter, toDisposable } from './CancellationToken';
import { FuzzyScore } from './FuzzyScorer';

export enum CompletionItemKind {
  Text = 0,
  Method = 1,
  Function = 2,
  Constructor = 3,
  Field = 4,
  Variable = 5,
  Class = 6,
  Interface = 7,
  Module = 8,
  Property = 9,
  Unit = 10,
  Value = 11,
  Enum = 12,
  Keyword = 13,
  Snippet = 14,
  Color = 15,
  File = 16,
  Reference = 17,
  Folder = 18,
  Constant = 20,
  Struct = 21,
  Event = 22,
  Operator = 23,
  TypeParameter = 24
}

export enum CompletionTriggerKind {
  Invoke = 0,
  TriggerCharacter = 1,
  TriggerForIncompleteCompletions = 2
}

export enum InsertTextRule {
  None = 0,
  InsertAsSnippet = 4
}

export enum CompletionItemTag {
  Deprecated = 1
}

export interface ICompletionItemLabel {
  label: string;
  detail?: string;
  description?: string;
}

export interface IMarkdownString {
  value: string;
  isTrusted?: boolean;
}

export interface ICompletionRange {
  insert: IRange;
  replace: IRange;
}

export interface ITextEdit {
  range: IRange;
  text: string;
}

export interface ICompletionItem {
  label: string | ICompletionItemLabel;
  kind?: CompletionItemKind;
  tags?: CompletionItemTag[];
  detail?: string;
  documentation?: string | IMarkdownString;
  sortText?: string;
  filterText?: string;
  preselect?: boolean;
  insertText?: string;
  insertTextRules?: InsertTextRule;
  range?: IRange | ICompletionRange;
  commitCharacters?: string[];
  additionalTextEdits?: ITextEdit[];
  /** Optional line distance hint from proximity providers (smaller = closer to cursor). */
  distance?: number;
}

export interface ICompletionList {
  suggestions: ICompletionItem[];
  incomplete?: boolean;
  dispose?(): void;
}

export interface ICompletionContext {
  triggerKind: CompletionTriggerKind;
  triggerCharacter?: string;
}

export interface ICompletionProvider {
  readonly id?: string;
  readonly triggerCharacters?: string[];
  provideCompletionItems(
    buffer: ITextBuffer,
    position: Position,
    context: ICompletionContext,
    token: ICancellationToken
  ):
    | ICompletionList
    | ICompletionItem[]
    | null
    | undefined
    | Promise<ICompletionList | ICompletionItem[] | null | undefined>;
  resolveCompletionItem?(
    item: ICompletionItem,
    token: ICancellationToken
  ): ICompletionItem | null | undefined | Promise<ICompletionItem | null | undefined>;
}

export interface ISuggestOptions {
  enabled?: boolean;
  quickSuggestions?: boolean;
  quickSuggestionsDelay?: number;
  wordBasedSuggestions?: boolean;
  acceptSuggestionOnEnter?: 'on' | 'smart' | 'off';
  acceptSuggestionOnCommitCharacter?: boolean;
  insertMode?: 'insert' | 'replace';
  snippetSuggestions?: 'top' | 'bottom' | 'inline' | 'none';
  suggestMemory?: 'first' | 'recentlyUsed' | 'recentlyUsedByPrefix';
  filterGraceful?: boolean;
  matchOnWordStartOnly?: boolean;
  localityBonus?: boolean;
  reopenOnDelete?: boolean;
  snippetsPreventQuickSuggestions?: boolean;
  showIcons?: boolean;
  showInlineDetails?: boolean;
  showStatusBar?: boolean;
}

export function isCompletionRange(range: IRange | ICompletionRange): range is ICompletionRange {
  return 'insert' in range && 'replace' in range;
}

function isIRange(range: unknown): range is IRange {
  return (
    typeof range === 'object' &&
    range !== null &&
    'startLineNumber' in range &&
    'startColumn' in range &&
    'endLineNumber' in range &&
    'endColumn' in range
  );
}

/**
 * Normalized completion item wrapper used internally by CompletionModel & SuggestModel.
 * Reference: vs/editor/contrib/suggest/browser/suggest.ts (CompletionItem)
 */
export class ResolvedCompletionItem {
  readonly editStart: Position;
  readonly editInsertEnd: Position;
  readonly editReplaceEnd: Position;

  readonly textLabel: string;
  readonly labelLow: string;
  readonly sortTextLow?: string;
  readonly filterTextLow?: string;

  readonly isInvalid: boolean = false;

  score: FuzzyScore = FuzzyScore.Default;
  distance: number = 0;
  idx: number = 0;
  word?: string;

  private _resolveDone: boolean;
  private _resolveCache?: Promise<void>;

  constructor(
    readonly position: Position,
    readonly completion: ICompletionItem,
    readonly container: ICompletionList,
    readonly provider: ICompletionProvider
  ) {
    this.textLabel =
      typeof completion.label === 'string'
        ? completion.label
        : (completion.label?.label ?? '');
    this.labelLow = this.textLabel.toLowerCase();
    this.isInvalid = !this.textLabel;

    this.sortTextLow = (completion.sortText ?? this.textLabel).toLowerCase();
    this.filterTextLow = completion.filterText ? completion.filterText.toLowerCase() : undefined;
    this.distance = completion.distance ?? 0;

    const range = completion.range;
    if (!range) {
      this.editStart = position.clone();
      this.editInsertEnd = position.clone();
      this.editReplaceEnd = position.clone();
    } else if (isIRange(range)) {
      this.editStart = new Position(range.startLineNumber, range.startColumn);
      this.editInsertEnd = new Position(range.endLineNumber, range.endColumn);
      this.editReplaceEnd = new Position(range.endLineNumber, range.endColumn);
      this.isInvalid =
        this.isInvalid ||
        range.startLineNumber !== range.endLineNumber ||
        range.startLineNumber !== position.lineNumber;
    } else if (isCompletionRange(range)) {
      this.editStart = new Position(range.insert.startLineNumber, range.insert.startColumn);
      this.editInsertEnd = new Position(range.insert.endLineNumber, range.insert.endColumn);
      this.editReplaceEnd = new Position(range.replace.endLineNumber, range.replace.endColumn);
      this.isInvalid =
        this.isInvalid ||
        range.insert.startLineNumber !== range.insert.endLineNumber ||
        range.replace.startLineNumber !== range.replace.endLineNumber ||
        range.insert.startLineNumber !== position.lineNumber ||
        range.replace.startLineNumber !== position.lineNumber ||
        range.insert.startColumn !== range.replace.startColumn;
    } else {
      this.editStart = position.clone();
      this.editInsertEnd = position.clone();
      this.editReplaceEnd = position.clone();
      this.isInvalid = true;
    }

    this._resolveDone = typeof provider.resolveCompletionItem !== 'function';
  }

  get isResolved(): boolean {
    return this._resolveDone;
  }

  get insertText(): string {
    return this.completion.insertText ?? this.textLabel;
  }

  async resolve(token: ICancellationToken): Promise<void> {
    if (this._resolveDone) {
      return;
    }
    if (!this._resolveCache) {
      const sub = token.onCancellationRequested(() => {
        this._resolveCache = undefined;
      });
      this._resolveCache = Promise.resolve(
        this.provider.resolveCompletionItem!(this.completion, token)
      )
        .then(value => {
          if (value && !token.isCancellationRequested) {
            Object.assign(this.completion, value);
          }
          if (!token.isCancellationRequested) {
            this._resolveDone = true;
          }
        })
        .catch(() => {
          this._resolveCache = undefined;
        })
        .finally(() => {
          sub.dispose();
        });
    }
    return this._resolveCache;
  }
}

interface IRegistryEntry {
  selector: string | string[] | '*';
  provider: ICompletionProvider;
  specificity: number;
}

export class CompletionProviderRegistry implements IDisposable {
  private readonly _entries: IRegistryEntry[] = [];
  private readonly _onDidChange = new SimpleEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  register(languageSelector: string | string[] | '*', provider: ICompletionProvider): IDisposable {
    const specificity = languageSelector === '*' ? 1 : 10;
    const entry: IRegistryEntry = { selector: languageSelector, provider, specificity };
    this._entries.push(entry);
    this._onDidChange.fire(undefined);

    return toDisposable(() => {
      const idx = this._entries.indexOf(entry);
      if (idx !== -1) {
        this._entries.splice(idx, 1);
        this._onDidChange.fire(undefined);
      }
    });
  }

  getProvidersForLanguage(languageId: string): ICompletionProvider[] {
    return this.getOrderedProviderGroups(languageId).flat();
  }

  /**
   * Returns matching providers grouped by specificity descending (VS Code LanguageFeatureRegistry.orderedGroups):
   * language-specific/LSP providers first, wildcard (`*`) providers last.
   */
  getOrderedProviderGroups(languageId: string): ICompletionProvider[][] {
    const normalized = languageId.toLowerCase();
    const matched: IRegistryEntry[] = [];

    for (const entry of this._entries) {
      if (entry.selector === '*') {
        matched.push(entry);
      } else if (typeof entry.selector === 'string') {
        if (entry.selector.toLowerCase() === normalized) {
          matched.push(entry);
        }
      } else if (Array.isArray(entry.selector)) {
        if (entry.selector.some(lang => lang.toLowerCase() === normalized)) {
          matched.push(entry);
        }
      }
    }

    matched.sort((a, b) => b.specificity - a.specificity);

    const groups: ICompletionProvider[][] = [];
    let currentScore: number | undefined;
    let currentGroup: ICompletionProvider[] = [];

    for (const entry of matched) {
      if (currentScore !== entry.specificity) {
        currentScore = entry.specificity;
        currentGroup = [];
        groups.push(currentGroup);
      }
      currentGroup.push(entry.provider);
    }

    return groups;
  }

  getAllTriggerCharacters(languageId: string): Set<string> {
    const chars = new Set<string>();
    for (const provider of this.getProvidersForLanguage(languageId)) {
      if (provider.triggerCharacters) {
        for (const ch of provider.triggerCharacters) {
          chars.add(ch);
        }
      }
    }
    return chars;
  }

  dispose(): void {
    this._entries.length = 0;
    this._onDidChange.dispose();
  }
}

export function normalizeProviderResult(
  raw: ICompletionList | ICompletionItem[] | null | undefined
): ICompletionList | undefined {
  if (!raw) {
    return undefined;
  }
  if (Array.isArray(raw)) {
    return { suggestions: raw, incomplete: false };
  }
  return raw;
}

export function computeDefaultCompletionRange(
  buffer: ITextBuffer,
  position: Position,
  wordBounds: { startColumn: number; endColumn: number } | null
): ICompletionRange {
  const replaceRange = wordBounds
    ? new Range(position.lineNumber, wordBounds.startColumn, position.lineNumber, wordBounds.endColumn)
    : new Range(position.lineNumber, position.column, position.lineNumber, position.column);
  const insertRange = new Range(
    replaceRange.startLineNumber,
    replaceRange.startColumn,
    position.lineNumber,
    Math.max(replaceRange.startColumn, Math.min(position.column, buffer.getLineLength(position.lineNumber) + 1))
  );
  return { insert: insertRange, replace: replaceRange };
}
