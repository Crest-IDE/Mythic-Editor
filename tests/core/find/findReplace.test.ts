import { describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../../src/core/buffer/PieceTreeTextBuffer';
import {
  FindReplaceState,
  MATCHES_LIMIT,
  SearchParams,
  USUAL_WORD_SEPARATORS,
  findMatches,
  parseReplaceString
} from '../../../src/core/find';
import { Range } from '../../../src/core/model/Range';

describe('Core Find & Replace Engine', () => {
  describe('TextModelSearch (findMatches)', () => {
    it('finds plain text matches (case-insensitive and case-sensitive)', () => {
      const buffer = new PieceTreeTextBuffer('Hello world\nhello MYTHIC\nHELLO again', '\n');
      const fullRange = new Range(1, 1, 3, 12);

      const insensitive = findMatches(
        buffer,
        new SearchParams('hello', false, false, null),
        fullRange,
        false,
        MATCHES_LIMIT
      );
      expect(insensitive.map((m) => m.range)).toEqual([
        new Range(1, 1, 1, 6),
        new Range(2, 1, 2, 6),
        new Range(3, 1, 3, 6)
      ]);

      const sensitive = findMatches(
        buffer,
        new SearchParams('hello', false, true, null),
        fullRange,
        false,
        MATCHES_LIMIT
      );
      expect(sensitive.map((m) => m.range)).toEqual([new Range(2, 1, 2, 6)]);
    });

    it('respects whole-word boundaries', () => {
      const buffer = new PieceTreeTextBuffer('foo bar foobar foo_bar (foo) foo.', '\n');
      const fullRange = new Range(1, 1, 1, buffer.getLineLength(1) + 1);

      const matches = findMatches(
        buffer,
        new SearchParams('foo', false, true, USUAL_WORD_SEPARATORS),
        fullRange,
        false,
        MATCHES_LIMIT
      );

      expect(matches.map((m) => m.range)).toEqual([
        new Range(1, 1, 1, 4),
        new Range(1, 25, 1, 28),
        new Range(1, 30, 1, 33)
      ]);
    });

    it('supports regex with capture groups and prevents infinite loops on empty matches', () => {
      const buffer = new PieceTreeTextBuffer('ab\ncd', '\n');
      const fullRange = new Range(1, 1, 2, 3);

      const zeroLen = findMatches(
        buffer,
        new SearchParams('^', true, true, null),
        fullRange,
        false,
        MATCHES_LIMIT
      );
      expect(zeroLen.length).toBeGreaterThanOrEqual(2);

      const buf2 = new PieceTreeTextBuffer('key1=val1; key2=val2;', '\n');
      const captured = findMatches(
        buf2,
        new SearchParams('(\\w+)=(\\w+)', true, true, null),
        new Range(1, 1, 1, buf2.getLineLength(1) + 1),
        true,
        MATCHES_LIMIT
      );
      expect(captured).toHaveLength(2);
      expect(captured[0].matches).toEqual(['key1=val1', 'key1', 'val1']);
      expect(captured[1].matches).toEqual(['key2=val2', 'key2', 'val2']);
    });

    it('supports multiline regex across LF and CRLF buffers', () => {
      const buffer = new PieceTreeTextBuffer('alpha\r\nbeta\r\ngamma', '\r\n');
      const fullRange = new Range(1, 1, 3, 6);

      const matches = findMatches(
        buffer,
        new SearchParams('alpha\\nbeta', true, true, null),
        fullRange,
        false,
        MATCHES_LIMIT
      );

      expect(matches).toHaveLength(1);
      expect(matches[0].range).toEqual(new Range(1, 1, 2, 5));
    });

    it('throws on invalid regex in parseSearchRequestOrThrow', () => {
      const params = new SearchParams('[unclosed', true, false, null);
      expect(() => params.parseSearchRequestOrThrow()).toThrow();
      expect(params.parseSearchRequest()).toBeNull();
    });
  });

  describe('ReplacePattern', () => {
    it('expands capture groups, escapes, and case modifiers', () => {
      expect(parseReplaceString('$2-$1').buildReplaceString(['a=b', 'a', 'b'])).toBe('b-a');
      expect(parseReplaceString('$$$&').buildReplaceString(['hi'])).toBe('$hi');
      expect(parseReplaceString('\\n\\t\\\\').buildReplaceString(['x'])).toBe('\n\t\\');
      expect(parseReplaceString('\\u$1').buildReplaceString(['foo', 'bar'])).toBe('Bar');
      expect(parseReplaceString('\\U$1\\E-$2').buildReplaceString(['x', 'bar', 'baz'])).toBe(
        'BAR-baz'
      );
    });

    it('preserves case when preserveCase is enabled', () => {
      const pattern = parseReplaceString('banana');
      expect(pattern.buildReplaceString(['APPLE'], true)).toBe('BANANA');
      expect(pattern.buildReplaceString(['apple'], true)).toBe('banana');
      expect(pattern.buildReplaceString(['Apple'], true)).toBe('Banana');
    });
  });

  describe('FindReplaceState', () => {
    it('emits granular change events', () => {
      const state = new FindReplaceState();
      const events: string[] = [];
      state.onFindReplaceStateChange((e) => {
        if (e.isRevealed) events.push('revealed');
        if (e.searchString) events.push('searchString');
        if (e.matchesCount) events.push('matchesCount');
      });

      state.change({ isRevealed: true, searchString: 'test' }, true);
      state.changeMatchInfo(1, 3, new Range(1, 1, 1, 5));

      expect(events).toEqual(['revealed', 'searchString', 'matchesCount']);
      expect(state.matchesPosition).toBe(1);
      expect(state.matchesCount).toBe(3);
    });
  });
});
