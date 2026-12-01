/**
 * Mythic Editor - Suggest Recency Memory
 *
 * Ported from Microsoft VS Code (MIT License)
 * Reference: vs/editor/contrib/suggest/browser/suggestMemory.ts
 */

import { CompletionItemKind, ResolvedCompletionItem } from './CompletionTypes';

export type SuggestMemoryMode = 'first' | 'recentlyUsed' | 'recentlyUsedByPrefix';

export interface IMemoryEntry {
  type: CompletionItemKind | undefined;
  insertText: string;
  touch: number;
}

abstract class MemoryStrategy {
  constructor(readonly name: SuggestMemoryMode) {}

  select(_languageId: string, _leadingWord: string, items: ResolvedCompletionItem[]): number {
    if (items.length === 0) {
      return 0;
    }
    const topScore = items[0].score[0];
    for (let i = 0; i < items.length; i++) {
      if (items[i].score[0] !== topScore) {
        break;
      }
      if (items[i].completion.preselect) {
        return i;
      }
    }
    return 0;
  }

  abstract memorize(languageId: string, leadingWord: string, item: ResolvedCompletionItem): void;
  abstract toJSON(): unknown;
  abstract fromJSON(data: unknown): void;
}

export class NoMemory extends MemoryStrategy {
  constructor() {
    super('first');
  }

  memorize(): void {
    // no-op
  }

  toJSON(): undefined {
    return undefined;
  }

  fromJSON(): void {
    // no-op
  }
}

export class LRUMemory extends MemoryStrategy {
  private readonly _cache = new Map<string, IMemoryEntry>();
  private readonly _maxSize: number;
  private _seq = 0;

  constructor(maxSize = 300) {
    super('recentlyUsed');
    this._maxSize = maxSize;
  }

  memorize(languageId: string, _leadingWord: string, item: ResolvedCompletionItem): void {
    const key = `${languageId}/${item.textLabel}`;
    if (this._cache.has(key)) {
      this._cache.delete(key);
    }
    this._cache.set(key, {
      touch: this._seq++,
      type: item.completion.kind,
      insertText: item.insertText
    });
    while (this._cache.size > this._maxSize) {
      const oldestKey = this._cache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this._cache.delete(oldestKey);
    }
  }

  override select(languageId: string, leadingWord: string, items: ResolvedCompletionItem[]): number {
    if (items.length === 0) {
      return 0;
    }
    if (/\s$/.test(leadingWord)) {
      return super.select(languageId, leadingWord, items);
    }

    const topScore = items[0].score[0];
    let indexPreselect = -1;
    let indexRecency = -1;
    let seq = -1;

    for (let i = 0; i < items.length; i++) {
      if (items[i].score[0] !== topScore) {
        break;
      }
      const key = `${languageId}/${items[i].textLabel}`;
      const entry = this._cache.get(key);
      if (
        entry &&
        entry.touch > seq &&
        entry.type === items[i].completion.kind &&
        entry.insertText === items[i].insertText
      ) {
        seq = entry.touch;
        indexRecency = i;
      }
      if (items[i].completion.preselect && indexPreselect === -1) {
        indexPreselect = i;
      }
    }

    if (indexRecency !== -1) {
      return indexRecency;
    }
    if (indexPreselect !== -1) {
      return indexPreselect;
    }
    return 0;
  }

  toJSON(): [string, IMemoryEntry][] {
    return Array.from(this._cache.entries());
  }

  fromJSON(data: unknown): void {
    this._cache.clear();
    if (!Array.isArray(data)) {
      return;
    }
    let idx = 0;
    for (const pair of data) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1] === 'object') {
        const val = pair[1] as IMemoryEntry;
        this._cache.set(pair[0], {
          type: val.type,
          insertText: val.insertText,
          touch: idx++
        });
      }
    }
    this._seq = idx;
  }
}

export class PrefixMemory extends MemoryStrategy {
  private readonly _map = new Map<string, IMemoryEntry>();
  private readonly _maxSize: number;
  private _seq = 0;

  constructor(maxSize = 300) {
    super('recentlyUsedByPrefix');
    this._maxSize = maxSize;
  }

  memorize(languageId: string, leadingWord: string, item: ResolvedCompletionItem): void {
    const key = `${languageId}/${leadingWord}`;
    if (this._map.has(key)) {
      this._map.delete(key);
    }
    this._map.set(key, {
      type: item.completion.kind,
      insertText: item.insertText,
      touch: this._seq++
    });
    while (this._map.size > this._maxSize) {
      const oldestKey = this._map.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this._map.delete(oldestKey);
    }
  }

  override select(languageId: string, leadingWord: string, items: ResolvedCompletionItem[]): number {
    if (!leadingWord) {
      return super.select(languageId, leadingWord, items);
    }

    const prefixBase = `${languageId}/`;
    let entry = this._map.get(`${prefixBase}${leadingWord}`);
    if (!entry) {
      // Longest matching prefix fallback (mirrors VS Code TernarySearchTree.findSubstr)
      for (let len = leadingWord.length - 1; len >= 1; len--) {
        const candidate = this._map.get(`${prefixBase}${leadingWord.slice(0, len)}`);
        if (candidate) {
          entry = candidate;
          break;
        }
      }
    }

    if (entry) {
      for (let i = 0; i < items.length; i++) {
        if (
          items[i].completion.kind === entry.type &&
          items[i].insertText === entry.insertText
        ) {
          return i;
        }
      }
    }
    return super.select(languageId, leadingWord, items);
  }

  toJSON(): [string, IMemoryEntry][] {
    const entries = Array.from(this._map.entries())
      .sort((a, b) => b[1].touch - a[1].touch)
      .slice(0, 200);
    entries.forEach((entry, i) => {
      entry[1] = { ...entry[1], touch: i };
    });
    return entries;
  }

  fromJSON(data: unknown): void {
    this._map.clear();
    if (!Array.isArray(data)) {
      return;
    }
    let maxTouch = -1;
    for (const pair of data) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] && typeof pair[1] === 'object') {
        const val = pair[1] as IMemoryEntry;
        if (typeof val.touch === 'number' && val.touch > maxTouch) {
          maxTouch = val.touch;
        }
        this._map.set(pair[0], { ...val });
      }
    }
    this._seq = maxTouch + 1;
  }
}

export class SuggestMemory {
  private _strategy: MemoryStrategy;

  constructor(mode: SuggestMemoryMode = 'recentlyUsed', maxEntries = 300) {
    this._strategy = SuggestMemory._createStrategy(mode, maxEntries);
  }

  get mode(): SuggestMemoryMode {
    return this._strategy.name;
  }

  setMode(mode: SuggestMemoryMode, maxEntries = 300): void {
    if (this._strategy.name !== mode) {
      this._strategy = SuggestMemory._createStrategy(mode, maxEntries);
    }
  }

  select(languageId: string, leadingWord: string, items: ResolvedCompletionItem[]): number {
    return this._strategy.select(languageId, leadingWord, items);
  }

  memorize(languageId: string, leadingWord: string, item: ResolvedCompletionItem): void {
    this._strategy.memorize(languageId, leadingWord, item);
  }

  toJSON(): unknown {
    return this._strategy.toJSON();
  }

  fromJSON(data: unknown): void {
    this._strategy.fromJSON(data);
  }

  private static _createStrategy(mode: SuggestMemoryMode, maxEntries: number): MemoryStrategy {
    switch (mode) {
      case 'first':
        return new NoMemory();
      case 'recentlyUsedByPrefix':
        return new PrefixMemory(maxEntries);
      case 'recentlyUsed':
      default:
        return new LRUMemory(maxEntries);
    }
  }
}
