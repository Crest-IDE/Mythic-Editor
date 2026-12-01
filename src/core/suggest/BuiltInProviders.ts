/**
 * Mythic Editor - Built-in Word & Keyword Completion Providers
 *
 * Grounded in VS Code word-based completions & snippet/keyword suggestions,
 * optimized for large files with bounded window scanning.
 */

import { ITextBuffer } from '../buffer/ITextBuffer';
import { LanguageConfigurationRegistry } from '../language/LanguageConfigurationRegistry';
import { Position } from '../model/Position';
import { ICancellationToken } from './CancellationToken';
import {
  CompletionItemKind,
  CompletionTriggerKind,
  computeDefaultCompletionRange,
  ICompletionContext,
  ICompletionItem,
  ICompletionList,
  ICompletionProvider,
  InsertTextRule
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

function cloneGlobalRegex(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return new RegExp(pattern.source, flags);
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
  // Check character immediately before cursor when typing at token end
  const probeIdx = charIdx > 0 ? charIdx - 1 : 0;

  for (const tok of tokens) {
    if (probeIdx >= tok.startIndex && probeIdx < tok.endIndex) {
      return tok.type === 'comment' || tok.type === 'string';
    }
  }
  return false;
}

/**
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
        // Skip the active word currently being typed at the cursor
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

    // Expand outward from cursor line so closest symbols are collected first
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
        detail: 'word',
        range: defaultRange,
        distance
      });
    }

    return { suggestions, incomplete: false };
  }
}

const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  py: 'python',
  htm: 'html'
};

function makeKeywordItem(label: string): ICompletionItem {
  return { label, kind: CompletionItemKind.Keyword, detail: 'keyword' };
}

function makeSnippetItem(label: string, insertText: string, detail: string): ICompletionItem {
  return {
    label,
    kind: CompletionItemKind.Snippet,
    insertText,
    insertTextRules: InsertTextRule.InsertAsSnippet,
    detail
  };
}

const JS_COMMON_ITEMS: ICompletionItem[] = [
  ...[
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
    'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends',
    'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof',
    'let', 'new', 'null', 'return', 'static', 'super', 'switch', 'this',
    'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield'
  ].map(makeKeywordItem),
  makeSnippetItem('for', 'for (let ${1:i} = 0; ${1:i} < ${2:array}.length; ${1:i}++) {\n\t$0\n}', 'For Loop'),
  makeSnippetItem('forof', 'for (const ${1:item} of ${2:iterable}) {\n\t$0\n}', 'For-Of Loop'),
  makeSnippetItem('fn', 'function ${1:name}(${2:params}) {\n\t$0\n}', 'Function Declaration'),
  makeSnippetItem('afn', 'const ${1:name} = (${2:params}) => {\n\t$0\n};', 'Arrow Function'),
  makeSnippetItem('if', 'if (${1:condition}) {\n\t$0\n}', 'If Statement'),
  makeSnippetItem('trycatch', 'try {\n\t$1\n} catch (${2:error}) {\n\t$0\n}', 'Try / Catch'),
  makeSnippetItem('clg', 'console.log($1);$0', 'console.log')
];

const TS_EXTRA_ITEMS: ICompletionItem[] = [
  ...['abstract', 'as', 'declare', 'enum', 'implements', 'interface', 'keyof', 'namespace', 'private', 'protected', 'public', 'readonly', 'satisfies', 'type'].map(makeKeywordItem),
  makeSnippetItem('interface', 'interface ${1:Name} {\n\t$0\n}', 'TypeScript Interface'),
  makeSnippetItem('type', 'type ${1:Name} = $0;', 'Type Alias')
];

const PYTHON_ITEMS: ICompletionItem[] = [
  ...[
    'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break',
    'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally',
    'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal',
    'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'
  ].map(makeKeywordItem),
  makeSnippetItem('def', 'def ${1:name}(${2:args}):\n\t${3:pass}$0', 'Function Definition'),
  makeSnippetItem('class', 'class ${1:ClassName}:\n\tdef __init__(self${2:, args}):\n\t\t$0', 'Class Definition'),
  makeSnippetItem('ifmain', 'if __name__ == "__main__":\n\t${1:main()}$0', 'Main Guard')
];

const HTML_ITEMS: ICompletionItem[] = [
  ...['div', 'span', 'section', 'header', 'footer', 'main', 'article', 'button', 'input', 'form', 'label', 'ul', 'li', 'script', 'style', 'link', 'meta'].map(
    tag => makeSnippetItem(tag, `<${tag}>$1</${tag}>$0`, `<${tag}> element`)
  ),
  makeSnippetItem('html5', '<!DOCTYPE html>\n<html lang="${1:en}">\n<head>\n\t<meta charset="UTF-8" />\n\t<title>${2:Document}</title>\n</head>\n<body>\n\t$0\n</body>\n</html>', 'HTML5 Boilerplate'),
  makeSnippetItem('a', '<a href="${1:#}">${2:link}</a>$0', 'Anchor Tag'),
  makeSnippetItem('img', '<img src="${1:url}" alt="${2:alt}" />$0', 'Image Tag')
];

const CSS_ITEMS: ICompletionItem[] = [
  ...[
    'display', 'flex-direction', 'justify-content', 'align-items', 'gap',
    'position', 'top', 'right', 'bottom', 'left', 'width', 'height',
    'margin', 'padding', 'border', 'border-radius', 'background', 'color',
    'font-size', 'font-weight', 'line-height', 'overflow', 'z-index', 'transition'
  ].map(prop => ({ label: prop, kind: CompletionItemKind.Property, insertText: `${prop}: $1;$0`, insertTextRules: InsertTextRule.InsertAsSnippet, detail: 'CSS property' })),
  makeSnippetItem('flexcenter', 'display: flex;\njustify-content: center;\nalign-items: center;$0', 'Flex Center')
];

const CUSTOM_LANGUAGE_KEYWORDS = new Map<string, ICompletionItem[]>([
  ['javascript', JS_COMMON_ITEMS],
  ['typescript', [...JS_COMMON_ITEMS, ...TS_EXTRA_ITEMS]],
  ['python', PYTHON_ITEMS],
  ['html', HTML_ITEMS],
  ['css', CSS_ITEMS]
]);

export function registerLanguageKeywords(languageId: string, items: ICompletionItem[]): void {
  const normalized = LANGUAGE_ALIASES[languageId.toLowerCase()] ?? languageId.toLowerCase();
  const existing = CUSTOM_LANGUAGE_KEYWORDS.get(normalized) ?? [];
  CUSTOM_LANGUAGE_KEYWORDS.set(normalized, [...existing, ...items]);
}

export class KeywordCompletionProvider implements ICompletionProvider {
  readonly id = 'mythic.builtin.keyword';

  constructor(private readonly _contextSource: ISuggestContextSource) {}

  provideCompletionItems(
    buffer: ITextBuffer,
    position: Position,
    context: ICompletionContext,
    token: ICancellationToken
  ): ICompletionList | null {
    if (token.isCancellationRequested) {
      return null;
    }

    // Suppress keyword/snippet auto-triggers inside comments and strings (manual Ctrl+Space still allowed)
    if (context.triggerKind !== CompletionTriggerKind.Invoke) {
      const tokensProvider = this._contextSource.getTokensProvider?.();
      if (isPositionInCommentOrString(tokensProvider, position)) {
        return null;
      }
    }

    const rawLang = this._contextSource.getLanguageId().toLowerCase();
    const lang = LANGUAGE_ALIASES[rawLang] ?? rawLang;
    const entries = CUSTOM_LANGUAGE_KEYWORDS.get(lang);
    if (!entries || entries.length === 0) {
      return null;
    }

    const langConfig = LanguageConfigurationRegistry.getInstance().getLanguageConfiguration(lang);
    const activeBounds = getWordBoundsAtPosition(buffer, position, langConfig.wordPattern);
    const defaultRange = computeDefaultCompletionRange(buffer, position, activeBounds);

    const suggestions: ICompletionItem[] = entries.map(entry => ({
      ...entry,
      range: entry.range ?? defaultRange,
      distance: entry.kind === CompletionItemKind.Keyword ? 5 : 10
    }));

    return { suggestions, incomplete: false };
  }
}
