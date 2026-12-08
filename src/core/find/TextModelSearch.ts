/**
 * Mythic Editor - Core Find / Text Search Engine
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/common/model/textModelSearch.ts
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { Position } from '../model/Position';
import { Range } from '../model/Range';

export const MATCHES_LIMIT = 19999;
export const USUAL_WORD_SEPARATORS = '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?';

export class FindMatch {
  readonly range: Range;
  readonly matches: string[] | null;

  constructor(range: Range, matches: string[] | null) {
    this.range = range;
    this.matches = matches;
  }
}

export class SearchData {
  readonly regex: RegExp;
  readonly wordSeparators: Set<string> | null;
  readonly simpleSearch: string | null;

  constructor(regex: RegExp, wordSeparators: Set<string> | null, simpleSearch: string | null) {
    this.regex = regex;
    this.wordSeparators = wordSeparators;
    this.simpleSearch = simpleSearch;
  }
}

export function isMultilineRegexSource(searchString: string): boolean {
  if (!searchString || searchString.length === 0) {
    return false;
  }

  for (let i = 0, len = searchString.length; i < len; i++) {
    const chCode = searchString.charCodeAt(i);
    if (chCode === 10 /* \n */) {
      return true;
    }
    if (chCode === 92 /* \ */) {
      i++;
      if (i >= len) break;
      const next = searchString.charCodeAt(i);
      if (next === 110 /* n */ || next === 114 /* r */ || next === 87 /* W */) {
        return true;
      }
    }
  }

  return false;
}

function escapeRegExpCharacters(value: string): string {
  return value.replace(/[\\\{\}\*\+\?\|\^\$\.\[\]\(\)]/g, '\\$&');
}

export class SearchParams {
  readonly searchString: string;
  readonly isRegex: boolean;
  readonly matchCase: boolean;
  readonly wordSeparators: string | null;

  constructor(
    searchString: string,
    isRegex: boolean,
    matchCase: boolean,
    wordSeparators: string | null
  ) {
    this.searchString = searchString;
    this.isRegex = isRegex;
    this.matchCase = matchCase;
    this.wordSeparators = wordSeparators;
  }

  /**
   * Parses the search parameters into a compiled RegExp and optional fast-path string.
   * Throws a SyntaxError if `isRegex` is true and the pattern is invalid.
   */
  parseSearchRequestOrThrow(): SearchData | null {
    if (this.searchString === '') {
      return null;
    }

    const multiline = this.isRegex
      ? isMultilineRegexSource(this.searchString)
      : this.searchString.indexOf('\n') >= 0;

    const pattern = this.isRegex
      ? this.searchString
      : escapeRegExpCharacters(this.searchString);

    let flags = 'g';
    if (!this.matchCase) {
      flags += 'i';
    }
    if (multiline) {
      flags += 'm';
    }
    // Always enable unicode-aware matching when valid; fall back without 'u' if user regex uses non-u syntax
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, flags + 'u');
    } catch (uErr) {
      regex = new RegExp(pattern, flags);
    }

    let canUseSimpleSearch = !this.isRegex && !multiline;
    if (canUseSimpleSearch && this.searchString.toLowerCase() !== this.searchString.toUpperCase()) {
      canUseSimpleSearch = this.matchCase;
    }

    const separatorSet =
      this.wordSeparators !== null && this.wordSeparators.length > 0
        ? new Set(this.wordSeparators.split(''))
        : this.wordSeparators === ''
          ? new Set<string>()
          : null;

    return new SearchData(regex, separatorSet, canUseSimpleSearch ? this.searchString : null);
  }

  parseSearchRequest(): SearchData | null {
    try {
      return this.parseSearchRequestOrThrow();
    } catch {
      return null;
    }
  }
}

function isWordBoundaryChar(ch: string, wordSeparators: Set<string>): boolean {
  if (ch.length === 0) return true;
  if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') return true;
  return wordSeparators.has(ch);
}

function isWholeWordMatch(
  text: string,
  matchStart: number,
  matchEnd: number,
  wordSeparators: Set<string>
): boolean {
  const before = matchStart > 0 ? text.charAt(matchStart - 1) : '';
  const after = matchEnd < text.length ? text.charAt(matchEnd) : '';
  return isWordBoundaryChar(before, wordSeparators) && isWordBoundaryChar(after, wordSeparators);
}

function createFindMatch(
  range: Range,
  rawMatches: RegExpExecArray | null,
  captureMatches: boolean
): FindMatch {
  if (!captureMatches || !rawMatches) {
    return new FindMatch(range, null);
  }
  const matches: string[] = [];
  for (let i = 0; i < rawMatches.length; i++) {
    matches[i] = rawMatches[i] ?? '';
  }
  return new FindMatch(range, matches);
}

/**
 * Searches `buffer` within `searchRange` using VS Code's SearchParams semantics.
 */
export function findMatches(
  buffer: ITextBuffer,
  searchParams: SearchParams,
  searchRange: Range,
  captureMatches: boolean,
  limitResultCount: number = MATCHES_LIMIT
): FindMatch[] {
  const searchData = searchParams.parseSearchRequest();
  if (!searchData) {
    return [];
  }

  const normalizedRange = new Range(
    searchRange.startLineNumber,
    searchRange.startColumn,
    searchRange.endLineNumber,
    searchRange.endColumn
  );

  // Fast path: single-line simple string search (case-sensitive, non-regex, non-multiline)
  if (searchData.simpleSearch !== null && !searchData.wordSeparators) {
    return findMatchesSimpleLineByLine(
      buffer,
      searchData.simpleSearch,
      normalizedRange,
      captureMatches,
      limitResultCount
    );
  }

  // Single-line regex / case-insensitive / whole-word search (avoids full buffer concatenation when possible)
  if (!searchData.regex.multiline && searchData.simpleSearch === null && !isMultilineRegexSource(searchParams.searchString)) {
    return findMatchesRegexLineByLine(
      buffer,
      searchData,
      normalizedRange,
      captureMatches,
      limitResultCount
    );
  }

  if (searchData.simpleSearch !== null && searchData.wordSeparators) {
    return findMatchesSimpleWithWordSeparators(
      buffer,
      searchData.simpleSearch,
      searchData.wordSeparators,
      normalizedRange,
      captureMatches,
      limitResultCount
    );
  }

  // Multiline search over normalized LF text in `normalizedRange`
  return findMatchesMultiline(
    buffer,
    searchData,
    normalizedRange,
    captureMatches,
    limitResultCount
  );
}

function findMatchesSimpleLineByLine(
  buffer: ITextBuffer,
  needle: string,
  range: Range,
  captureMatches: boolean,
  limitResultCount: number
): FindMatch[] {
  const result: FindMatch[] = [];
  const needleLen = needle.length;
  if (needleLen === 0) return result;

  for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
    const lineText = buffer.getLineContent(line);
    const startCol = line === range.startLineNumber ? range.startColumn - 1 : 0;
    const endCol = line === range.endLineNumber ? range.endColumn - 1 : lineText.length;

    let idx = lineText.indexOf(needle, startCol);
    while (idx !== -1 && idx + needleLen <= endCol) {
      const matchRange = new Range(line, idx + 1, line, idx + 1 + needleLen);
      result.push(new FindMatch(matchRange, captureMatches ? [needle] : null));
      if (result.length >= limitResultCount) {
        return result;
      }
      idx = lineText.indexOf(needle, idx + needleLen);
    }
  }

  return result;
}

function findMatchesSimpleWithWordSeparators(
  buffer: ITextBuffer,
  needle: string,
  wordSeparators: Set<string>,
  range: Range,
  captureMatches: boolean,
  limitResultCount: number
): FindMatch[] {
  const result: FindMatch[] = [];
  const needleLen = needle.length;
  if (needleLen === 0) return result;

  for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
    const lineText = buffer.getLineContent(line);
    const startCol = line === range.startLineNumber ? range.startColumn - 1 : 0;
    const endCol = line === range.endLineNumber ? range.endColumn - 1 : lineText.length;

    let idx = lineText.indexOf(needle, startCol);
    while (idx !== -1 && idx + needleLen <= endCol) {
      if (isWholeWordMatch(lineText, idx, idx + needleLen, wordSeparators)) {
        const matchRange = new Range(line, idx + 1, line, idx + 1 + needleLen);
        result.push(new FindMatch(matchRange, captureMatches ? [needle] : null));
        if (result.length >= limitResultCount) {
          return result;
        }
      }
      idx = lineText.indexOf(needle, idx + needleLen);
    }
  }

  return result;
}

function findMatchesRegexLineByLine(
  buffer: ITextBuffer,
  searchData: SearchData,
  range: Range,
  captureMatches: boolean,
  limitResultCount: number
): FindMatch[] {
  const result: FindMatch[] = [];
  const regex = searchData.regex;

  for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
    const lineText = buffer.getLineContent(line);
    const startIdx = line === range.startLineNumber ? range.startColumn - 1 : 0;
    const endIdx = line === range.endLineNumber ? range.endColumn - 1 : lineText.length;
    const slice = endIdx < lineText.length ? lineText.slice(0, endIdx) : lineText;

    regex.lastIndex = startIdx;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(slice)) !== null) {
      const matchStart = m.index;
      const matchEnd = matchStart + m[0].length;

      if (matchEnd > endIdx) {
        break;
      }

      if (!searchData.wordSeparators || isWholeWordMatch(slice, matchStart, matchEnd, searchData.wordSeparators)) {
        const matchRange = new Range(line, matchStart + 1, line, matchEnd + 1);
        result.push(createFindMatch(matchRange, m, captureMatches));
        if (result.length >= limitResultCount) {
          return result;
        }
      }

      // Prevent infinite loop on zero-length regex matches (e.g. `^`, `$`, `a*`)
      if (m[0].length === 0) {
        if (regex.lastIndex >= slice.length) {
          break;
        }
        // Step past surrogate pair if needed
        const ch = slice.charCodeAt(regex.lastIndex);
        if (ch >= 0xd800 && ch <= 0xdbff && regex.lastIndex + 1 < slice.length) {
          regex.lastIndex += 2;
        } else {
          regex.lastIndex += 1;
        }
      }
    }
  }

  return result;
}

function findMatchesMultiline(
  buffer: ITextBuffer,
  searchData: SearchData,
  range: Range,
  captureMatches: boolean,
  limitResultCount: number
): FindMatch[] {
  const result: FindMatch[] = [];
  const regex = searchData.regex;
  const baseOffset = buffer.getOffsetAt(new Position(range.startLineNumber, range.startColumn));
  const rawText = buffer.getValueInRange(range);

  // If CRLF exists in buffer, normalize to LF for regex matching while keeping offset mapping
  const hasCRLF = rawText.indexOf('\r\n') !== -1;
  let searchText = rawText;
  let normToRaw: number[] | null = null;

  if (hasCRLF) {
    normToRaw = [];
    const chars: string[] = [];
    for (let i = 0; i < rawText.length; i++) {
      if (rawText.charCodeAt(i) === 13 && rawText.charCodeAt(i + 1) === 10) {
        normToRaw.push(i);
        chars.push('\n');
        i++;
        continue;
      }
      normToRaw.push(i);
      chars.push(rawText[i]);
    }
    normToRaw.push(rawText.length);
    searchText = chars.join('');
  }

  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(searchText)) !== null) {
    const normStart = m.index;
    const normEnd = normStart + m[0].length;

    if (!searchData.wordSeparators || isWholeWordMatch(searchText, normStart, normEnd, searchData.wordSeparators)) {
      const rawStart = normToRaw ? normToRaw[normStart] : normStart;
      const rawEnd = normToRaw ? normToRaw[normEnd] : normEnd;
      const startPos = buffer.getPositionAt(baseOffset + rawStart);
      const endPos = buffer.getPositionAt(baseOffset + rawEnd);
      const matchRange = new Range(
        startPos.lineNumber,
        startPos.column,
        endPos.lineNumber,
        endPos.column
      );
      result.push(createFindMatch(matchRange, m, captureMatches));
      if (result.length >= limitResultCount) {
        return result;
      }
    }

    if (m[0].length === 0) {
      if (regex.lastIndex >= searchText.length) {
        break;
      }
      const ch = searchText.charCodeAt(regex.lastIndex);
      if (ch >= 0xd800 && ch <= 0xdbff && regex.lastIndex + 1 < searchText.length) {
        regex.lastIndex += 2;
      } else {
        regex.lastIndex += 1;
      }
    }
  }

  return result;
}
