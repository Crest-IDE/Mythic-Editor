/**
 * Mythic Editor - Built-in Word-Based Completion Provider
 *
 * Grounded in VS Code:
 * - vs/editor/browser/services/editorWorkerService.ts (WordBasedCompletionItemProvider)
 * - vs/editor/common/config/editorOptions.ts (quickSuggestions comments/strings off)
 *
 * Provides document word completions (CompletionItemKind.Text) as a fallback
 * when no language/LSP provider produces results, using bounded scanning for large files.
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { LanguageConfigurationRegistry } from '../language/LanguageConfigurationRegistry';
import { Position } from '../model/Position';
import { ICancellationToken } from './CancellationToken';
import {
  CompletionItemKind,
  computeDefaultCompletionRange,
  ICompletionContext,
  ICompletionItem,
  ICompletionList,
  ICompletionProvider
} from './CompletionTypes';

export interface ISuggestTokenSpan {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly type: string;
}

export interface ITokenContextProvider {
  getLineTokensIfCached?(lineNumber: number): readonly ISuggestTokenSpan[] | undefined;
  getLineTokens?(lineNumber: number): readonly ISuggestTokenSpan[] | undefined;
}

export interface ISuggestContextSource {
  getLanguageId(): string;
  getTokensProvider?(): ITokenContextProvider | null | undefined;
}

const DEFAULT_WORD_REGEX = /[a-zA-Z_$][a-zA-Z0-9_$]*/g;
const MAX_SCAN_LINE_RADIUS = 500;
const MAX_UNIQUE_WORDS = 2000;
const MAX_LINE_SCAN_LENGTH = 2000;

function cloneGlobalRegex(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return new RegExp(pattern.source, flags);
}

export function getWordBoundsAtPosition(
  buffer: ITextBuffer,
  position: Position,
  wordPattern?: RegExp
): { startColumn: number; endColumn: number; word: string } | null {
  const line = buffer.getLineContent(position.lineNumber);
  if (!line) {
    return null;
  }

  const cursorIdx = Math.min(Math.max(0, position.column - 1), line.length);
  const regex = cloneGlobalRegex(wordPattern ?? DEFAULT_WORD_REGEX);
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (cursorIdx >= start && cursorIdx <= end) {
      return {
        startColumn: start + 1,
        endColumn: end + 1,
        word: match[0]
      };
    }
    if (start > cursorIdx) {
      break;
    }
    if (match[0].length === 0) {
      regex.lastIndex++;
    }
  }

  return null;
}

export function isPositionInCommentOrString(
  tokensProvider: ITokenContextProvider | null | undefined,
  position: Position
): boolean {
  if (!tokensProvider) {
    return false;
  }
  const tokens =
    tokensProvider.getLineTokensIfCached?.(position.lineNumber) ??
    tokensProvider.getLineTokens?.(position.lineNumber);
  if (!tokens || tokens.length === 0) {
    return false;
  }

  const charIdx = Math.max(0, position.column - 1);
  const probeIdx = charIdx > 0 ? charIdx - 1 : 0;

  for (const tok of tokens) {
    if (probeIdx >= tok.startIndex && probeIdx < tok.endIndex) {
      return tok.type === 'comment' || tok.type === 'string';
    }
  }
  return false;
}

/**
 * VS Code-style word-based completion provider (`*` wildcard fallback).
 * Scans a bounded window around the cursor for identifier words in the buffer.
 */
export class WordCompletionProvider implements ICompletionProvider {
  readonly id = 'mythic.builtin.word';

  constructor(private readonly _contextSource: ISuggestContextSource) {}

  provideCompletionItems(
    buffer: ITextBuffer,
    position: Position,
    _context: ICompletionContext,
    token: ICancellationToken
  ): ICompletionList | null {
    if (token.isCancellationRequested) {
      return null;
    }

    const languageId = this._contextSource.getLanguageId();
    const langConfig = LanguageConfigurationRegistry.getInstance().getLanguageConfiguration(languageId);
    const wordPattern = langConfig.wordPattern ?? DEFAULT_WORD_REGEX;
    const activeBounds = getWordBoundsAtPosition(buffer, position, wordPattern);
    const defaultRange = computeDefaultCompletionRange(buffer, position, activeBounds);

    const totalLines = buffer.getLineCount();
    const minLine = Math.max(1, position.lineNumber - MAX_SCAN_LINE_RADIUS);
    const maxLine = Math.min(totalLines, position.lineNumber + MAX_SCAN_LINE_RADIUS);

    const seenWords = new Map<string, number>();
    const activeStartIdx = activeBounds ? activeBounds.startColumn - 1 : -1;
    const activeEndIdx = activeBounds ? activeBounds.endColumn - 1 : -1;

    const scanLine = (lineNum: number): void => {
      const content = buffer.getLineContent(lineNum);
      if (!content) {
        return;
      }
      const slice =
        content.length > MAX_LINE_SCAN_LENGTH ? content.slice(0, MAX_LINE_SCAN_LENGTH) : content;
      const regex = cloneGlobalRegex(wordPattern);
      const distance = Math.abs(lineNum - position.lineNumber);

      let match: RegExpExecArray | null;
      while ((match = regex.exec(slice)) !== null) {
        const word = match[0];
        if (!word) {
          regex.lastIndex++;
          continue;
        }
        if (
          lineNum === position.lineNumber &&
          activeBounds &&
          match.index === activeStartIdx &&
          match.index + word.length === activeEndIdx
        ) {
          continue;
        }
        if (word.length < 2 || /^\d+$/.test(word)) {
          continue;
        }

        const existingDist = seenWords.get(word);
        if (existingDist === undefined) {
          if (seenWords.size >= MAX_UNIQUE_WORDS) {
            return;
          }
          seenWords.set(word, distance);
        } else if (distance < existingDist) {
          seenWords.set(word, distance);
        }
      }
    };

    scanLine(position.lineNumber);
    const maxOffset = Math.max(position.lineNumber - minLine, maxLine - position.lineNumber);
    for (let offset = 1; offset <= maxOffset; offset++) {
      if (token.isCancellationRequested || seenWords.size >= MAX_UNIQUE_WORDS) {
        break;
      }
      if (position.lineNumber - offset >= minLine) {
        scanLine(position.lineNumber - offset);
      }
      if (position.lineNumber + offset <= maxLine) {
        scanLine(position.lineNumber + offset);
      }
    }

    const suggestions: ICompletionItem[] = [];
    for (const [word, distance] of seenWords) {
      suggestions.push({
        label: word,
        kind: CompletionItemKind.Text,
        insertText: word,
        range: defaultRange,
        distance
      });
    }

    return { suggestions, incomplete: false };
  }
}
