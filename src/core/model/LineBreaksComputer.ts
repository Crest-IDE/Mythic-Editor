/**
 * Mythic Editor - Monospace Line Breaks Computer
 *
 * Portions derived from Microsoft Monaco Editor (MIT License)
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Reference: vs/editor/common/viewModel/monospaceLineBreaksComputer.ts
 *
 * Calculates word-wrap break offsets for monospace text lines using Kinsoku Shori
 * rules (Japanese/Chinese ideographic wrapping, break-before and break-after classifiers).
 */

export enum WrappingIndent {
  None = 0,
  Same = 1,
  Indent = 2,
  DeepIndent = 3
}

export const enum CharacterClass {
  NONE = 0,
  BREAK_BEFORE = 1,
  BREAK_AFTER = 2,
  BREAK_IDEOGRAPHIC = 3 // for Han and Kana
}

export const DEFAULT_BREAK_BEFORE_CHARS = '([{‘“〈《「『【〔（［｛｢£¥＄￡￥+＋';
export const DEFAULT_BREAK_AFTER_CHARS =
  ' \t})]?|/&.,;¢°′″‰℃、。｡､￠，．：；？！％・･ゝゞヽヾーァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎゕゖㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ々ㇿ々〻ｧｨｩｪｫｬｭｮｯｰ”〉》」』】〕）］｝｣';

export type WordBreakMode = 'normal' | 'keepAll';

export class LineBreaksComputer {
  private static defaultClassifier: WrappingCharacterClassifier | null = null;

  public static getDefaultClassifier(): WrappingCharacterClassifier {
    if (!this.defaultClassifier) {
      this.defaultClassifier = new WrappingCharacterClassifier(
        DEFAULT_BREAK_BEFORE_CHARS,
        DEFAULT_BREAK_AFTER_CHARS
      );
    }
    return this.defaultClassifier;
  }

  public static createLineBreaks(
    _lineNumber: number,
    lineText: string,
    tabSize: number,
    wrappingColumn: number,
    wrappingIndent: WrappingIndent | string = WrappingIndent.Same,
    wordBreak: WordBreakMode = 'normal'
  ): ILineBreakData | null {
    let resolvedIndent = WrappingIndent.Same;
    if (typeof wrappingIndent === 'string') {
      switch (wrappingIndent.toLowerCase()) {
        case 'none': resolvedIndent = WrappingIndent.None; break;
        case 'indent': resolvedIndent = WrappingIndent.Indent; break;
        case 'deepindent': resolvedIndent = WrappingIndent.DeepIndent; break;
        default: resolvedIndent = WrappingIndent.Same; break;
      }
    } else if (typeof wrappingIndent === 'number') {
      resolvedIndent = wrappingIndent;
    }

    return createLineBreaks(
      this.getDefaultClassifier(),
      lineText,
      tabSize,
      wrappingColumn,
      resolvedIndent,
      wordBreak
    );
  }
}

export class WrappingCharacterClassifier {
  private readonly asciiMap: Uint8Array = new Uint8Array(256);
  private readonly map: Map<number, CharacterClass> = new Map();

  constructor(breakBeforeChars: string = DEFAULT_BREAK_BEFORE_CHARS, breakAfterChars: string = DEFAULT_BREAK_AFTER_CHARS) {
    for (let i = 0; i < breakBeforeChars.length; i++) {
      const code = breakBeforeChars.charCodeAt(i);
      this.set(code, CharacterClass.BREAK_BEFORE);
    }
    for (let i = 0; i < breakAfterChars.length; i++) {
      const code = breakAfterChars.charCodeAt(i);
      this.set(code, CharacterClass.BREAK_AFTER);
    }
  }

  private set(charCode: number, charClass: CharacterClass): void {
    if (charCode >= 0 && charCode < 256) {
      this.asciiMap[charCode] = charClass;
    } else {
      this.map.set(charCode, charClass);
    }
  }

  public get(charCode: number): CharacterClass {
    if (charCode >= 0 && charCode < 256) {
      return this.asciiMap[charCode] as CharacterClass;
    }

    // CJK Unified Ideographs (0x4E00 - 0x9FFF)
    // CJK Unified Ideographs Extension A (0x3400 - 0x4DBF)
    // Hiragana and Katakana (0x3040 - 0x30FF)
    if (
      (charCode >= 0x3040 && charCode <= 0x30ff) ||
      (charCode >= 0x3400 && charCode <= 0x4dbf) ||
      (charCode >= 0x4e00 && charCode <= 0x9fff)
    ) {
      return CharacterClass.BREAK_IDEOGRAPHIC;
    }

    return this.map.get(charCode) ?? CharacterClass.NONE;
  }
}

/**
 * Kinsoku Shori rules:
 * - Don't break after a leading character (e.g. open bracket).
 * - Don't break before a trailing character (e.g. comma, period).
 */
export function canBreak(
  prevCharCode: number,
  prevCharCodeClass: CharacterClass,
  charCode: number,
  charCodeClass: CharacterClass,
  isKeepAll: boolean = false
): boolean {
  // Never break before space (space stays at end of wrapped line)
  if (charCode === 32) {
    return false;
  }

  return (
    // Break at the end of multiple BREAK_AFTER
    (prevCharCodeClass === CharacterClass.BREAK_AFTER && charCodeClass !== CharacterClass.BREAK_AFTER) ||
    // Break at the start of multiple BREAK_BEFORE
    (prevCharCodeClass !== CharacterClass.BREAK_BEFORE && charCodeClass === CharacterClass.BREAK_BEFORE) ||
    // Ideographic breaks (Han/Kana)
    (!isKeepAll && prevCharCodeClass === CharacterClass.BREAK_IDEOGRAPHIC && charCodeClass !== CharacterClass.BREAK_AFTER) ||
    (!isKeepAll && charCodeClass === CharacterClass.BREAK_IDEOGRAPHIC && prevCharCodeClass !== CharacterClass.BREAK_BEFORE)
  );
}

function isFullWidthCharacter(charCode: number): boolean {
  return (
    (charCode >= 0x1100 && charCode <= 0x115f) ||
    (charCode >= 0x2e80 && charCode <= 0xa4cf && charCode !== 0x303f) ||
    (charCode >= 0xac00 && charCode <= 0xd7a3) ||
    (charCode >= 0xf900 && charCode <= 0xfaff) ||
    (charCode >= 0xfe10 && charCode <= 0xfe19) ||
    (charCode >= 0xfe30 && charCode <= 0xfe6f) ||
    (charCode >= 0xff00 && charCode <= 0xff60) ||
    (charCode >= 0xffe0 && charCode <= 0xffe6)
  );
}

export function computeCharWidth(charCode: number, visibleColumn: number, tabSize: number): number {
  if (charCode === 9) {
    // Tab (\t)
    return tabSize - (visibleColumn % tabSize);
  }
  if (isFullWidthCharacter(charCode)) {
    return 2;
  }
  return 1;
}

export function computeWrappedTextIndentLength(
  lineText: string,
  tabSize: number,
  wrappingColumn: number,
  wrappingIndent: WrappingIndent
): number {
  let wrappedTextIndentLength = 0;
  if (wrappingIndent !== WrappingIndent.None) {
    // Find first non-whitespace character
    let firstNonWhitespaceIndex = -1;
    for (let i = 0; i < lineText.length; i++) {
      const ch = lineText.charCodeAt(i);
      if (ch !== 32 && ch !== 9) {
        firstNonWhitespaceIndex = i;
        break;
      }
    }

    if (firstNonWhitespaceIndex !== -1) {
      // Track existing leading indent
      for (let i = 0; i < firstNonWhitespaceIndex; i++) {
        const charCode = lineText.charCodeAt(i);
        const charWidth = charCode === 9 ? tabSize - (wrappedTextIndentLength % tabSize) : 1;
        wrappedTextIndentLength += charWidth;
      }

      // Add extra tabs according to wrapping indent mode
      const additionalTabs =
        wrappingIndent === WrappingIndent.DeepIndent ? 2 : wrappingIndent === WrappingIndent.Indent ? 1 : 0;
      for (let i = 0; i < additionalTabs; i++) {
        const charWidth = tabSize - (wrappedTextIndentLength % tabSize);
        wrappedTextIndentLength += charWidth;
      }

      // If indent is wider than the wrapping column itself, stick to beginning of line
      if (wrappedTextIndentLength + 2 > wrappingColumn) {
        wrappedTextIndentLength = 0;
      }
    }
  }
  return wrappedTextIndentLength;
}

export interface ILineBreakData {
  /**
   * Character offsets within the line where breaks occur.
   * E.g. [50, 95, 120] for a 120-character line wrapped into 3 segments.
   */
  readonly breakOffsets: number[];
  /**
   * Visible columns where breaks occur.
   */
  readonly breakOffsetsVisibleColumn: number[];
  /**
   * Number of space columns to indent wrapped continuation lines.
   */
  readonly wrappedTextIndentLength: number;
}

/**
 * Computes line break offsets for a single line text.
 * Returns null if the line fits within wrappingColumn without wrapping.
 */
export function createLineBreaks(
  classifier: WrappingCharacterClassifier,
  lineText: string,
  tabSize: number,
  wrappingColumn: number,
  wrappingIndent: WrappingIndent = WrappingIndent.Same,
  wordBreak: 'normal' | 'keepAll' = 'normal'
): ILineBreakData | null {
  if (wrappingColumn <= 0 || lineText.length <= 1) {
    return null;
  }

  const len = lineText.length;
  // Fast path: if character count <= wrappingColumn and line contains no tabs or wide chars,
  // visible width equals len and cannot exceed wrappingColumn.
  if (len <= wrappingColumn) {
    let hasTabOrWide = false;
    for (let i = 0; i < len; i++) {
      const code = lineText.charCodeAt(i);
      if (code === 9 || code >= 0x1100) {
        hasTabOrWide = true;
        break;
      }
    }
    if (!hasTabOrWide) {
      return null;
    }
  }

  const isKeepAll = wordBreak === 'keepAll';
  const wrappedTextIndentLength = computeWrappedTextIndentLength(lineText, tabSize, wrappingColumn, wrappingIndent);
  const wrappedLineBreakColumn = Math.max(1, wrappingColumn - wrappedTextIndentLength);

  const breakingOffsets: number[] = [];
  const breakingOffsetsVisibleColumn: number[] = [];
  let breakingOffsetsCount = 0;

  let breakOffset = 0;
  let breakOffsetVisibleColumn = 0;
  let breakingColumn = wrappingColumn;

  let prevCharCode = lineText.charCodeAt(0);
  let visibleColumn = computeCharWidth(prevCharCode, 0, tabSize);
  let startOffset = 1;

  // Handle high surrogate at start of line
  if (prevCharCode >= 0xd800 && prevCharCode <= 0xdbff) {
    visibleColumn += 1;
    startOffset++;
    prevCharCode = lineText.charCodeAt(1);
  }
  let prevCharCodeClass = classifier.get(prevCharCode);

  for (let i = startOffset; i < len; i++) {
    const charStartOffset = i;
    let charCode = lineText.charCodeAt(i);
    let charCodeClass: CharacterClass;
    let charWidth: number;

    // Surrogate pair handling (never break surrogate pair)
    if (charCode >= 0xd800 && charCode <= 0xdbff) {
      i++;
      charCodeClass = CharacterClass.NONE;
      charWidth = 2;
    } else {
      charCodeClass = classifier.get(charCode);
      charWidth = computeCharWidth(charCode, visibleColumn, tabSize);
    }

    if (canBreak(prevCharCode, prevCharCodeClass, charCode, charCodeClass, isKeepAll)) {
      breakOffset = charStartOffset;
      breakOffsetVisibleColumn = visibleColumn;
    }

    visibleColumn += charWidth;

    // Check if adding this character exceeds breaking column
    if (visibleColumn > breakingColumn) {
      if (breakOffset === 0 || visibleColumn - breakOffsetVisibleColumn > wrappedLineBreakColumn) {
        // Cannot break at word boundary, must hard-break at current character
        breakOffset = charStartOffset;
        breakOffsetVisibleColumn = visibleColumn - charWidth;
      }

      const currentLineStartOffset = breakingOffsetsCount > 0 ? breakingOffsets[breakingOffsetsCount - 1] : 0;
      if (breakOffset > currentLineStartOffset) {
        breakingOffsets[breakingOffsetsCount] = breakOffset;
        breakingOffsetsVisibleColumn[breakingOffsetsCount] = breakOffsetVisibleColumn;
        breakingOffsetsCount++;
        breakingColumn = breakOffsetVisibleColumn + wrappedLineBreakColumn;
        breakOffset = 0;
      }
    }

    prevCharCode = charCode;
    prevCharCodeClass = charCodeClass;
  }

  if (breakingOffsetsCount === 0) {
    return null;
  }

  // Add final segment to end of string
  breakingOffsets[breakingOffsetsCount] = len;
  breakingOffsetsVisibleColumn[breakingOffsetsCount] = visibleColumn;

  return {
    breakOffsets: breakingOffsets,
    breakOffsetsVisibleColumn: breakingOffsetsVisibleColumn,
    wrappedTextIndentLength: wrappedTextIndentLength
  };
}
