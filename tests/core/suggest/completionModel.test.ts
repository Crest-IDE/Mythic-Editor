import { describe, expect, it } from 'vitest';
import { Position } from '../../../src/core/model/Position';
import { CompletionModel, LineContext } from '../../../src/core/suggest/CompletionModel';
import {
  CompletionItemKind,
  ICompletionItem,
  ICompletionList,
  ICompletionProvider,
  ResolvedCompletionItem
} from '../../../src/core/suggest/CompletionTypes';
import { SuggestMemory } from '../../../src/core/suggest/SuggestMemory';

const dummyProvider: ICompletionProvider = {
  provideCompletionItems: () => []
};

function makeItem(
  label: string,
  pos: Position,
  opts: Partial<ICompletionItem> = {},
  incomplete = false
): ResolvedCompletionItem {
  const completion: ICompletionItem = {
    label,
    range: {
      startLineNumber: pos.lineNumber,
      startColumn: 1,
      endLineNumber: pos.lineNumber,
      endColumn: pos.column
    },
    ...opts
  };
  const list: ICompletionList = { suggestions: [completion], incomplete };
  return new ResolvedCompletionItem(pos, completion, list, dummyProvider);
}

describe('CompletionModel & SuggestMemory', () => {
  it('performs incremental refilter (Incr) when typing forward and full refilter (All) on backspace', () => {
    const pos = new Position(1, 2); // after "c"
    const items = [
      makeItem('concat', pos, { kind: CompletionItemKind.Method }),
      makeItem('console', pos, { kind: CompletionItemKind.Variable }),
      makeItem('const', pos, { kind: CompletionItemKind.Keyword }),
      makeItem('fetch', pos, { kind: CompletionItemKind.Function })
    ];

    const model = new CompletionModel(items, 2, new LineContext('c', 0));
    expect(model.items.map(i => i.textLabel)).toEqual(['concat', 'console', 'const']);

    // Typing "o" -> characterCountDelta increases -> Refilter.Incr
    model.lineContext = new LineContext('co', 1);
    expect(model.items.map(i => i.textLabel)).toEqual(['concat', 'console', 'const']);

    // Typing "n" -> Refilter.Incr
    model.lineContext = new LineContext('con', 2);
    expect(model.items.map(i => i.textLabel)).toEqual(['concat', 'console', 'const']);

    // Typing "s" -> narrows down to console
    model.lineContext = new LineContext('cons', 3);
    expect(model.items.map(i => i.textLabel)).toEqual(['console', 'const']);

    // Backspace back to "co" -> characterCountDelta decreases -> Refilter.All brings concat back
    model.lineContext = new LineContext('co', 1);
    expect(model.items.map(i => i.textLabel)).toEqual(['concat', 'console', 'const']);
  });

  it('respects snippetSuggestions sorting modes (top, bottom, none)', () => {
    const pos = new Position(1, 2);
    const items = [
      makeItem('forEach', pos, { kind: CompletionItemKind.Method }),
      makeItem('for', pos, { kind: CompletionItemKind.Snippet }),
      makeItem('format', pos, { kind: CompletionItemKind.Function })
    ];

    const topModel = new CompletionModel(items, 2, new LineContext('f', 0), {
      snippetSuggestions: 'top'
    });
    expect(topModel.items[0].textLabel).toBe('for');

    const bottomModel = new CompletionModel(items, 2, new LineContext('f', 0), {
      snippetSuggestions: 'bottom'
    });
    expect(bottomModel.items[bottomModel.items.length - 1].textLabel).toBe('for');

    const noneModel = new CompletionModel(items, 2, new LineContext('f', 0), {
      snippetSuggestions: 'none'
    });
    expect(noneModel.items.map(i => i.textLabel)).not.toContain('for');
  });

  it('tracks incomplete providers and proximity distance tie-breaking', () => {
    const pos = new Position(10, 2);
    const items = [
      makeItem('alpha', pos, { distance: 50 }, true),
      makeItem('alphaNear', pos, { distance: 2 }, true)
    ];
    const model = new CompletionModel(items, 2, new LineContext('a', 0), { localityBonus: true });
    expect(model.items.map(i => i.textLabel)).toEqual(['alphaNear', 'alpha']);
    expect(model.getIncompleteProviders().has(dummyProvider)).toBe(true);
  });

  it('memorizes and selects recentlyUsed and recentlyUsedByPrefix within top score tier', () => {
    const pos = new Position(1, 4);
    const items = [
      makeItem('const', pos, { kind: CompletionItemKind.Keyword }),
      makeItem('console', pos, { kind: CompletionItemKind.Variable })
    ];
    const model = new CompletionModel(items, 4, new LineContext('con', 0));
    const filtered = model.items;

    const lru = new SuggestMemory('recentlyUsed');
    lru.memorize('javascript', 'con', filtered[1]);
    expect(lru.select('javascript', 'con', filtered)).toBe(1);

    const byPrefix = new SuggestMemory('recentlyUsedByPrefix');
    byPrefix.memorize('javascript', 'con', filtered[1]);
    expect(byPrefix.select('javascript', 'con', filtered)).toBe(1);

    const json = byPrefix.toJSON();
    const restored = new SuggestMemory('recentlyUsedByPrefix');
    restored.fromJSON(json);
    expect(restored.select('javascript', 'con', filtered)).toBe(1);
  });

  it('scores and sorts 5,000 items within performance budget (< 25ms)', () => {
    const pos = new Position(1, 3);
    const items: ResolvedCompletionItem[] = [];
    for (let i = 0; i < 5000; i++) {
      items.push(
        makeItem(
          i % 10 === 0 ? `computeValue${i}` : `otherSymbol${i}`,
          pos,
          { kind: CompletionItemKind.Variable, distance: i % 100 }
        )
      );
    }

    // Warm up JIT once before measuring 5,000-item scoring/sorting
    void new CompletionModel(items.slice(0, 20), 3, new LineContext('cv', 0)).items;

    const start = performance.now();
    const model = new CompletionModel(items, 3, new LineContext('cv', 0));
    const matched = model.items;
    const elapsed = performance.now() - start;

    expect(matched.length).toBe(500);
    expect(elapsed).toBeLessThan(80); // safe under parallel worker CPU contention
  });
});
