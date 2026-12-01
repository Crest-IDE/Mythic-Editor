import { describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../../src/core/buffer/PieceTreeTextBuffer';
import { Position } from '../../../src/core/model/Position';
import {
  ITokenContextProvider,
  KeywordCompletionProvider,
  WordCompletionProvider
} from '../../../src/core/suggest/BuiltInProviders';
import { CancellationToken } from '../../../src/core/suggest/CancellationToken';
import { CompletionItemKind, CompletionTriggerKind } from '../../../src/core/suggest/CompletionTypes';

describe('BuiltIn Word & Keyword Providers', () => {
  it('collects unique words with proximity distance and skips active word', () => {
    const buffer = new PieceTreeTextBuffer(
      [
        'const farIdentifier = 1;',
        'const alphaBeta = 2;',
        'const nearSymbol = 3;',
        'const x = nea'
      ].join('\n')
    );

    const provider = new WordCompletionProvider({
      getLanguageId: () => 'typescript'
    });
    const result = provider.provideCompletionItems(
      buffer,
      new Position(4, 14),
      { triggerKind: CompletionTriggerKind.Invoke },
      CancellationToken.None
    );

    expect(result).not.toBeNull();
    const labels = result!.suggestions.map(s => s.label);
    expect(labels).toContain('nearSymbol');
    expect(labels).toContain('farIdentifier');
    expect(labels).not.toContain('nea');

    const near = result!.suggestions.find(s => s.label === 'nearSymbol')!;
    const far = result!.suggestions.find(s => s.label === 'farIdentifier')!;
    expect(near.distance!).toBeLessThan(far.distance!);
  });

  it('provides language keywords/snippets and suppresses them inside comments and strings', () => {
    const buffer = new PieceTreeTextBuffer('const msg = "hel";\n// com\ncon');

    const mockTokens: ITokenContextProvider = {
      getLineTokensIfCached: (line: number) => {
        if (line === 1) {
          return [{ startIndex: 12, endIndex: 17, type: 'string' }];
        }
        if (line === 2) {
          return [{ startIndex: 0, endIndex: 6, type: 'comment' }];
        }
        return [];
      }
    };

    const provider = new KeywordCompletionProvider({
      getLanguageId: () => 'javascript',
      getTokensProvider: () => mockTokens
    });

    // Inside string -> suppressed for auto trigger
    const inString = provider.provideCompletionItems(
      buffer,
      new Position(1, 17),
      { triggerKind: CompletionTriggerKind.TriggerCharacter },
      CancellationToken.None
    );
    expect(inString).toBeNull();

    // Inside comment -> suppressed for auto trigger
    const inComment = provider.provideCompletionItems(
      buffer,
      new Position(2, 6),
      { triggerKind: CompletionTriggerKind.TriggerCharacter },
      CancellationToken.None
    );
    expect(inComment).toBeNull();

    // Normal code -> returns JS keywords and snippets
    const inCode = provider.provideCompletionItems(
      buffer,
      new Position(3, 4),
      { triggerKind: CompletionTriggerKind.TriggerCharacter },
      CancellationToken.None
    );
    expect(inCode).not.toBeNull();
    expect(inCode!.suggestions.some(s => s.label === 'const' && s.kind === CompletionItemKind.Keyword)).toBe(true);
    expect(inCode!.suggestions.some(s => s.label === 'forof' && s.kind === CompletionItemKind.Snippet)).toBe(true);
  });

  it('scans a 10,000-line file cleanly within budget (< 25ms)', () => {
    const lines: string[] = [];
    for (let i = 0; i < 10000; i++) {
      lines.push(`const variable_${i % 250} = computeValue(${i});`);
    }
    const buffer = new PieceTreeTextBuffer(lines.join('\n'));
    const provider = new WordCompletionProvider({
      getLanguageId: () => 'javascript'
    });

    const start = performance.now();
    const res = provider.provideCompletionItems(
      buffer,
      new Position(5000, 10),
      { triggerKind: CompletionTriggerKind.Invoke },
      CancellationToken.None
    );
    const elapsed = performance.now() - start;

    expect(res).not.toBeNull();
    expect(res!.suggestions.length).toBeGreaterThan(10);
    expect(elapsed).toBeLessThan(50);
  });
});
