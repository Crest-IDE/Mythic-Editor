import { bench, describe } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { PrefixSumComputer } from '@mythic/core/model/PrefixSumComputer';
import { Position } from '@mythic/core/model/Position';
import { BracketMatching } from '@mythic/core/language/BracketMatching';
import {
  CompletionItemKind,
  CompletionTriggerKind,
  ICompletionItem,
  ICompletionList,
  ICompletionProvider,
  ResolvedCompletionItem
} from '@mythic/core/suggest/CompletionTypes';
import { CompletionModel, LineContext } from '@mythic/core/suggest/CompletionModel';
import { WordCompletionProvider } from '@mythic/core/suggest/BuiltInProviders';
import { CancellationToken } from '@mythic/core/suggest/CancellationToken';
import { RenderedLinesCollection, ILineTokensProvider } from '@mythic/view/RenderedLinesCollection';
import { Viewport } from '@mythic/view/Viewport';
import { EditorView } from '@mythic/view/EditorView';
import { TreeSitterHighlighter } from '@mythic/syntax/TreeSitterHighlighter';
import { setupMockDom } from '../tests/helpers/mockDom';

// Initialize mock DOM once for view-layer benchmarks
const { createMount } = setupMockDom({ width: 412, height: 860 });

// Preload Tree-sitter JS grammar once if WASM assets are available
let treeSitterReady = false;
try {
  await TreeSitterHighlighter.init();
  const lang = await TreeSitterHighlighter.loadLanguage('javascript');
  treeSitterReady = lang !== null;
} catch {
  treeSitterReady = false;
}

const JS_2K = Array.from({ length: 2000 }, (_, i) => {
  if (i % 10 === 0) return `function calc_${i}(a, b) {`;
  if (i % 10 === 9) return `}`;
  return `  const v_${i} = (a + b) * ${i}; // inline comment`;
}).join('\n');

const LONG_SINGLE_LINE = 'const token = calculateValue(alpha, beta, gamma); '.repeat(2500); // ~125KB single line

const WORD_SUGGEST_BUFFER = new PieceTreeTextBuffer(
  Array.from({ length: 5000 }, (_, i) => `const variable_${i % 250} = computeValue(${i});`).join('\n'),
  '\n'
);

const COMPLETION_ITEMS: ResolvedCompletionItem[] = (() => {
  const pos = new Position(1, 3);
  const dummyProvider: ICompletionProvider = { provideCompletionItems: () => [] };
  return Array.from({ length: 5000 }, (_, i) => {
    const label = i % 10 === 0 ? `computeValue${i}` : `otherSymbol${i}`;
    const completion: ICompletionItem = {
      label,
      kind: CompletionItemKind.Variable,
      distance: i % 100,
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 3 }
    };
    const list: ICompletionList = { suggestions: [completion] };
    return new ResolvedCompletionItem(pos, completion, list, dummyProvider);
  });
})();

describe('Editor Pipeline Benchmarks', () => {
  bench('PrefixSumComputer 20k lines: 500 incremental updates + viewLine lookups', () => {
    const psc = new PrefixSumComputer(new Uint32Array(20_000).fill(1));
    let sum = 0;
    for (let i = 0; i < 500; i++) {
      psc.setValue((i * 37) % 20_000, 1 + (i % 4));
      sum += psc.getLocationAtViewLine(1 + ((i * 53) % psc.getTotalSum())).modelLineNumber;
    }
    if (sum < 0) throw new Error('unreachable');
  });

  bench('RenderedLinesCollection: 40 scroll frames over 2,000 tokenized lines', () => {
    const container = createMount();
    const viewport = new Viewport(21, 8.4, 8.4);
    const provider: ILineTokensProvider = {
      getLineTokens: () => [
        { startIndex: 2, endIndex: 7, type: 'keyword' },
        { startIndex: 8, endIndex: 14, type: 'variable' },
        { startIndex: 25, endIndex: 29, type: 'number' }
      ]
    };
    const collection = new RenderedLinesCollection(container as unknown as HTMLElement, viewport, provider);
    const buf = new PieceTreeTextBuffer(JS_2K, '\n');

    for (let step = 0; step < 40; step++) {
      const start = 1 + step * 45;
      collection.update(start, start + 42, buf);
    }
  });

  bench('EditorView mount & initial wrap on 125KB single long line', () => {
    const mount = createMount();
    const buf = new PieceTreeTextBuffer(LONG_SINGLE_LINE, '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, {
      wordWrap: 'on',
      languageId: 'javascript'
    });
    if (view.getTotalViewLines() <= 1) throw new Error('expected wrapped lines');
  });

  bench('CompletionModel score & sort 5,000 items (full filter)', () => {
    const model = new CompletionModel(COMPLETION_ITEMS, 3, new LineContext('cv', 0));
    if (model.items.length === 0) throw new Error('expected matches');
  });

  bench('CompletionModel incremental refilter (cv -> cva) on 5,000 items', () => {
    const model = new CompletionModel(COMPLETION_ITEMS, 3, new LineContext('cv', 0));
    void model.items;
    model.lineContext = new LineContext('cva', 0);
    void model.items;
  });

  bench('WordCompletionProvider scan 5,000-line buffer', () => {
    const provider = new WordCompletionProvider({ getLanguageId: () => 'javascript' });
    const res = provider.provideCompletionItems(
      WORD_SUGGEST_BUFFER,
      new Position(5000, 10),
      { triggerKind: CompletionTriggerKind.Invoke },
      CancellationToken.None
    );
    if (!res || res.suggestions.length === 0) throw new Error('expected suggestions');
  });

  bench('BracketMatching.getInvalidBrackets on 2,000-line nested file', () => {
    const buf = new PieceTreeTextBuffer(JS_2K, '\n');
    const invalid = BracketMatching.getInvalidBrackets(buf);
    if (invalid.length !== 0) throw new Error('expected balanced brackets');
  });

  if (treeSitterReady) {
    const tsBuf = new PieceTreeTextBuffer(JS_2K, '\n');
    const hl = new TreeSitterHighlighter('javascript');
    hl.update(tsBuf);

    bench('TreeSitterHighlighter incremental edit + prepareViewport (2,000 lines)', () => {
      tsBuf.insert(10, ' ');
      hl.update(tsBuf);
      hl.prepareViewport(1, 45);
      tsBuf.delete(10, 1);
      hl.update(tsBuf);
    });
  }
});
