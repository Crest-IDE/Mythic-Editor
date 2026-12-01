import { describe, expect, it } from 'vitest';
import {
  anyScore,
  fuzzyScore,
  fuzzyScoreGracefulAggressive,
  FuzzyScore,
  getMatchRanges
} from '../../../src/core/suggest/FuzzyScorer';

describe('FuzzyScorer', () => {
  it('scores prefix matches higher than mid-word matches and returns highlight spans', () => {
    const prefix = fuzzyScore('con', 'con', 0, 'console', 'console', 0);
    const camel = fuzzyScore('gbd', 'gbd', 0, 'getBoundingClientRect', 'getboundingclientrect', 0);
    expect(prefix).toBeDefined();
    expect(camel).toBeDefined();
    expect(prefix![0]).toBeGreaterThan(camel![0]);

    const ranges = getMatchRanges(prefix);
    expect(ranges).toEqual([{ start: 0, end: 3 }]);
  });

  it('prefers camelCase / snake_case boundaries over weak inner matches', () => {
    const camel = fuzzyScore('gsp', 'gsp', 0, 'getSetPos', 'getsetpos', 0);
    const weak = fuzzyScore('gsp', 'gsp', 0, 'gossipers', 'gossipers', 0);

    expect(camel).toBeDefined();
    if (weak) {
      expect(camel![0]).toBeGreaterThan(weak[0]);
    }

    const snake = fuzzyScore('fb', 'fb', 0, 'foo_bar', 'foo_bar', 0);
    expect(snake).toBeDefined();
    expect(getMatchRanges(snake)).toEqual([
      { start: 0, end: 1 },
      { start: 4, end: 5 }
    ]);
  });

  it('supports firstMatchCanBeWeak when matchOnWordStartOnly is false', () => {
    const strict = fuzzyScore('log', 'log', 0, 'dialog', 'dialog', 0, {
      firstMatchCanBeWeak: false,
      boostFullMatch: true
    });
    const weak = fuzzyScore('log', 'log', 0, 'dialog', 'dialog', 0, {
      firstMatchCanBeWeak: true,
      boostFullMatch: true
    });
    expect(strict).toBeUndefined();
    expect(weak).toBeDefined();
    expect(getMatchRanges(weak)).toEqual([{ start: 3, end: 6 }]);
  });

  it('supports graceful typo swaps and anyScore fallback', () => {
    const swapped = fuzzyScoreGracefulAggressive('cnosole', 'cnosole', 0, 'console', 'console', 0);
    expect(swapped).toBeDefined();

    const fallback = anyScore('xyz', 'xyz', 0, 'myValue', 'myvalue', 0);
    expect(fallback[0]).toBe(0);
    expect(FuzzyScore.isDefault(FuzzyScore.Default)).toBe(true);
  });
});
