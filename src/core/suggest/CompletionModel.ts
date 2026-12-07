/**
 * Mythic Editor - Completion Model (Filtering, Ranking & Incremental Refilter)
 *
 * Ported from Microsoft VS Code (MIT License)
 * Reference: vs/editor/contrib/suggest/browser/completionModel.ts
 */

import {
  CompletionItemKind,
  ICompletionProvider,
  ResolvedCompletionItem
} from './CompletionTypes';
import {
  anyScore,
  FuzzyScore,
  fuzzyScore,
  fuzzyScoreGracefulAggressive,
  FuzzyScoreOptions,
  FuzzyScorer
} from './FuzzyScorer';

export class LineContext {
  constructor(
    readonly leadingLineContent: string,
    readonly characterCountDelta: number
  ) {}
}

const enum Refilter {
  Nothing = 0,
  All = 1,
  Incr = 2
}

export interface ICompletionModelOptions {
  snippetSuggestions?: 'top' | 'bottom' | 'inline' | 'none';
  filterGraceful?: boolean;
  matchOnWordStartOnly?: boolean;
  localityBonus?: boolean;
}

export class CompletionModel {
  private readonly _items: ResolvedCompletionItem[];
  private readonly _column: number;
  private readonly _options: ICompletionModelOptions;
  private readonly _snippetCompareFn: (a: ResolvedCompletionItem, b: ResolvedCompletionItem) => number;
  private readonly _fuzzyScoreOptions: FuzzyScoreOptions;

  private _lineContext: LineContext;
  private _refilterKind: Refilter;
  private _filteredItems?: ResolvedCompletionItem[];
  private _itemsByProvider?: Map<ICompletionProvider, ResolvedCompletionItem[]>;

  constructor(
    items: ResolvedCompletionItem[],
    column: number,
    lineContext: LineContext,
    options: ICompletionModelOptions = {}
  ) {
    this._items = items;
    this._column = column;
    this._options = options;
    this._lineContext = lineContext;
    this._refilterKind = Refilter.All;
    this._fuzzyScoreOptions = {
      boostFullMatch: true,
      firstMatchCanBeWeak: options.matchOnWordStartOnly === false
    };

    const snippetMode = options.snippetSuggestions ?? 'inline';
    if (snippetMode === 'top') {
      this._snippetCompareFn = CompletionModel._compareCompletionItemsSnippetsUp;
    } else if (snippetMode === 'bottom') {
      this._snippetCompareFn = CompletionModel._compareCompletionItemsSnippetsDown;
    } else {
      this._snippetCompareFn = CompletionModel._compareCompletionItems;
    }
  }

  get lineContext(): LineContext {
    return this._lineContext;
  }

  set lineContext(value: LineContext) {
    if (
      this._lineContext.leadingLineContent !== value.leadingLineContent ||
      this._lineContext.characterCountDelta !== value.characterCountDelta
    ) {
      this._refilterKind =
        this._lineContext.characterCountDelta < value.characterCountDelta && this._filteredItems
          ? Refilter.Incr
          : Refilter.All;
      this._lineContext = value;
    }
  }

  get items(): ResolvedCompletionItem[] {
    this._ensureCachedState();
    return this._filteredItems!;
  }

  getItemsByProvider(): ReadonlyMap<ICompletionProvider, ResolvedCompletionItem[]> {
    this._ensureCachedState();
    return this._itemsByProvider!;
  }

  getIncompleteProviders(): Set<ICompletionProvider> {
    this._ensureCachedState();
    const result = new Set<ICompletionProvider>();
    for (const [provider, items] of this._itemsByProvider!) {
      if (items.length > 0 && items[0].container.incomplete) {
        result.add(provider);
      }
    }
    return result;
  }

  private _ensureCachedState(): void {
    if (this._refilterKind !== Refilter.Nothing) {
      this._createCachedState();
    }
  }

  private _createCachedState(): void {
    const rebuildByProvider = this._refilterKind === Refilter.All || !this._itemsByProvider;
    if (rebuildByProvider) {
      this._itemsByProvider = new Map();
    }

    const { leadingLineContent, characterCountDelta } = this._lineContext;
    let word = '';
    let wordLow = '';

    const source = this._refilterKind === Refilter.All ? this._items : this._filteredItems!;
    const target: ResolvedCompletionItem[] = [];
    const hideSnippets = this._options.snippetSuggestions === 'none';

    const useGraceful = this._options.filterGraceful !== false && source.length <= 2000;
    const scoreFn: FuzzyScorer = useGraceful ? fuzzyScoreGracefulAggressive : fuzzyScore;

    let lastProvider: ICompletionProvider | undefined;
    let lastProviderArr: ResolvedCompletionItem[] | undefined;

    for (let i = 0; i < source.length; i++) {
      const item = source[i];
      if (item.isInvalid) {
        continue;
      }

      if (rebuildByProvider) {
        if (item.provider !== lastProvider) {
          lastProvider = item.provider;
          lastProviderArr = this._itemsByProvider!.get(lastProvider);
          if (!lastProviderArr) {
            lastProviderArr = [];
            this._itemsByProvider!.set(lastProvider, lastProviderArr);
          }
        }
        lastProviderArr!.push(item);
      }

      if (hideSnippets && item.completion.kind === CompletionItemKind.Snippet) {
        continue;
      }

      const overwriteBefore = item.position.column - item.editStart.column;
      const wordLen = overwriteBefore + characterCountDelta - (item.position.column - this._column);
      if (wordLen < 0) {
        continue;
      }
      if (word.length !== wordLen) {
        word = wordLen === 0 ? '' : leadingLineContent.slice(-wordLen);
        wordLow = word.toLowerCase();
      }

      item.word = word;

      if (wordLen === 0) {
        item.score = FuzzyScore.Default;
      } else {
        let wordPos = 0;
        while (wordPos < overwriteBefore) {
          const ch = word.charCodeAt(wordPos);
          if (ch === 32 || ch === 9) {
            wordPos += 1;
          } else {
            break;
          }
        }

        if (wordPos >= wordLen) {
          item.score = FuzzyScore.Default;
        } else if (typeof item.completion.filterText === 'string') {
          const match = scoreFn(
            word,
            wordLow,
            wordPos,
            item.completion.filterText,
            item.filterTextLow!,
            0,
            this._fuzzyScoreOptions
          );
          if (!match) {
            continue;
          }
          if (item.completion.filterText.toLowerCase() === item.labelLow) {
            item.score = match;
          } else {
            item.score = anyScore(word, wordLow, wordPos, item.textLabel, item.labelLow, 0);
            item.score[0] = match[0];
          }
        } else {
          const match = scoreFn(
            word,
            wordLow,
            wordPos,
            item.textLabel,
            item.labelLow,
            0,
            this._fuzzyScoreOptions
          );
          if (!match) {
            continue;
          }
          item.score = match;
        }
      }

      item.idx = i;
      item.distance = this._options.localityBonus
        ? (item.completion.distance ?? item.distance ?? 0)
        : 0;
      target.push(item);
    }

    this._filteredItems = target.sort(this._snippetCompareFn);
    this._refilterKind = Refilter.Nothing;
  }

  private static _compareCompletionItems(a: ResolvedCompletionItem, b: ResolvedCompletionItem): number {
    if (a.score[0] > b.score[0]) {
      return -1;
    }
    if (a.score[0] < b.score[0]) {
      return 1;
    }
    if (a.distance < b.distance) {
      return -1;
    }
    if (a.distance > b.distance) {
      return 1;
    }
    if (a.idx < b.idx) {
      return -1;
    }
    if (a.idx > b.idx) {
      return 1;
    }
    return 0;
  }

  private static _compareCompletionItemsSnippetsDown(
    a: ResolvedCompletionItem,
    b: ResolvedCompletionItem
  ): number {
    if (a.completion.kind !== b.completion.kind) {
      if (a.completion.kind === CompletionItemKind.Snippet) {
        return 1;
      }
      if (b.completion.kind === CompletionItemKind.Snippet) {
        return -1;
      }
    }
    return CompletionModel._compareCompletionItems(a, b);
  }

  private static _compareCompletionItemsSnippetsUp(
    a: ResolvedCompletionItem,
    b: ResolvedCompletionItem
  ): number {
    if (a.completion.kind !== b.completion.kind) {
      if (a.completion.kind === CompletionItemKind.Snippet) {
        return -1;
      }
      if (b.completion.kind === CompletionItemKind.Snippet) {
        return 1;
      }
    }
    return CompletionModel._compareCompletionItems(a, b);
  }
}
