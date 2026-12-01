import { describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../../src/core/buffer/PieceTreeTextBuffer';
import { Position } from '../../../src/core/model/Position';
import {
  isPositionInCommentOrString,
  ITokenContextProvider,
  WordCompletionProvider
} from '../../../src/core/suggest/BuiltInProviders';
import { CancellationToken } from '../../../src/core/suggest/CancellationToken';
import {
  CompletionItemKind,
  CompletionProviderRegistry,
  CompletionTriggerKind
} from '../../../src/core/suggest/CompletionTypes';

describe('BuiltIn Word Completion Provider & Registry Specificity', () => {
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
    expect(result!.suggestions.every(s => s.kind === CompletionItemKind.Text)).toBe(true);

    const near = result!.suggestions.find(s => s.label === 'nearSymbol')!;
    const far = result!.suggestions.find(s => s.label === 'farIdentifier')!;
    expect(near.distance!).toBeLessThan(far.distance!);
  });

  it('detects comment and string tokens via ITokenContextProvider', () => {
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

    expect(isPositionInCommentOrString(mockTokens, new Position(1, 17))).toBe(true);
    expect(isPositionInCommentOrString(mockTokens, new Position(2, 6))).toBe(true);
    expect(isPositionInCommentOrString(mockTokens, new Position(3, 4))).toBe(false);
  });

  it('orders language-specific providers ahead of wildcard (*) fallback providers', () => {
    const registry = new CompletionProviderRegistry();
    const wildcard = { id: 'wildcard', provideCompletionItems: () => [] };
    const tsProvider = { id: 'ts', provideCompletionItems: () => [] };

    registry.register('*', wildcard);
    registry.register('typescript', tsProvider);

    const groups = registry.getOrderedProviderGroups('typescript');
    expect(groups).toEqual([[tsProvider], [wildcard]]);

    const pyGroups = registry.getOrderedProviderGroups('python');
    expect(pyGroups).toEqual([[wildcard]]);
  });

  it('scans a 10,000-line file cleanly within budget', () => {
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
    expect(elapsed).toBeLessThan(80);
  });
});
