/**
 * Mythic Editor - Find Decorations Manager
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/find/browser/findDecorations.ts
 */

import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { FindMatch } from '../core/find/TextModelSearch';
import { Position } from '../core/model/Position';
import { Range } from '../core/model/Range';
import { IDecorationItem, ViewDecorations } from './ViewDecorations';

const FIND_MATCH_HIGHLIGHT_COLOR = 'rgba(234, 92, 0, 0.33)';
const CURRENT_FIND_MATCH_COLOR = 'rgba(234, 92, 0, 0.65)';
const FIND_SCOPE_COLOR = 'rgba(82, 139, 255, 0.12)';
const DECORATION_OWNER = 'find';

export class FindDecorations {
  private matches: FindMatch[] = [];
  private findScopes: Range[] | null = null;
  private currentMatchRange: Range | null = null;
  private startPosition: Position = new Position(1, 1);

  constructor(
    private readonly viewDecorations: ViewDecorations,
    private readonly getBuffer: () => ITextBuffer
  ) {}

  getCount(): number {
    return this.matches.length;
  }

  getMatches(): readonly FindMatch[] {
    return this.matches;
  }

  getStartPosition(): Position {
    return this.startPosition;
  }

  setStartPosition(newStartPosition: Position): void {
    this.startPosition = newStartPosition;
  }

  set(findMatches: FindMatch[], findScopes: Range[] | null): void {
    this.matches = findMatches;
    this.findScopes = findScopes;
    this.syncDecorations();
  }

  setCurrentMatch(nextMatch: Range | null): number {
    this.currentMatchRange = nextMatch;
    this.syncDecorations();
    if (!nextMatch) return 0;
    return this.getMatchIndex(nextMatch);
  }

  getMatchIndex(range: Range): number {
    for (let i = 0; i < this.matches.length; i++) {
      if (this.matches[i].range.equalsRange(range)) {
        return i + 1;
      }
    }
    return 0;
  }

  getMatchAt(indexZeroBased: number): FindMatch | null {
    if (indexZeroBased < 0 || indexZeroBased >= this.matches.length) {
      return null;
    }
    return this.matches[indexZeroBased];
  }

  /**
   * Returns the first match at or after `position` (binary search), or null if none.
   */
  matchAfterPosition(position: Position): Range | null {
    if (this.matches.length === 0) {
      return null;
    }
    let low = 0;
    let high = this.matches.length - 1;
    let result: Range | null = null;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      const candidate = this.matches[mid].range;
      if (
        candidate.startLineNumber > position.lineNumber ||
        (candidate.startLineNumber === position.lineNumber &&
          candidate.startColumn >= position.column)
      ) {
        result = candidate;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }

    return result;
  }

  /**
   * Returns the last match ending at or before `position` (binary search), or null if none.
   */
  matchBeforePosition(position: Position): Range | null {
    if (this.matches.length === 0) {
      return null;
    }
    let low = 0;
    let high = this.matches.length - 1;
    let result: Range | null = null;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      const candidate = this.matches[mid].range;
      if (
        candidate.endLineNumber < position.lineNumber ||
        (candidate.endLineNumber === position.lineNumber &&
          candidate.endColumn <= position.column)
      ) {
        result = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return result;
  }

  reset(): void {
    this.matches = [];
    this.findScopes = null;
    this.currentMatchRange = null;
    this.viewDecorations.disposeOwner(DECORATION_OWNER);
  }

  private syncDecorations(): void {
    const buffer = this.getBuffer();
    const matchItems: IDecorationItem[] = [];
    const currentItems: IDecorationItem[] = [];

    for (let i = 0; i < this.matches.length; i++) {
      const range = this.matches[i].range;
      const isCurrent =
        this.currentMatchRange !== null && range.equalsRange(this.currentMatchRange);
      const target = isCurrent ? currentItems : matchItems;
      const color = isCurrent ? CURRENT_FIND_MATCH_COLOR : FIND_MATCH_HIGHLIGHT_COLOR;
      this.pushRangeDecorations(target, range, buffer, color);
    }

    const scopeItems: IDecorationItem[] = [];
    if (this.findScopes) {
      for (const scope of this.findScopes) {
        for (let line = scope.startLineNumber; line <= scope.endLineNumber; line++) {
          scopeItems.push({
            line,
            kind: 'line',
            wholeLine: true,
            color: FIND_SCOPE_COLOR
          });
        }
      }
    }

    this.viewDecorations.setDecorations(DECORATION_OWNER, 'matches', matchItems);
    this.viewDecorations.setDecorations(DECORATION_OWNER, 'currentMatch', currentItems);
    this.viewDecorations.setDecorations(DECORATION_OWNER, 'scope', scopeItems);
  }

  private pushRangeDecorations(
    out: IDecorationItem[],
    range: Range,
    buffer: ITextBuffer,
    color: string
  ): void {
    const lineCount = buffer.getLineCount();
    const startLine = Math.max(1, Math.min(lineCount, range.startLineNumber));
    const endLine = Math.max(startLine, Math.min(lineCount, range.endLineNumber));

    for (let line = startLine; line <= endLine; line++) {
      const lineLen = buffer.getLineLength(line);
      const startColumn = line === startLine ? range.startColumn : 1;
      const endColumn = line === endLine ? range.endColumn : lineLen + 1;
      if (endColumn <= startColumn && startLine !== endLine) {
        continue;
      }
      out.push({
        line,
        kind: 'line',
        wholeLine: false,
        startColumn,
        endColumn: Math.max(startColumn + 1, endColumn),
        color
      });
    }
  }
}
