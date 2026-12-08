/**
 * Mythic Editor - Replace Pattern Parser & Case-Preserving Replacer
 *
 * Portions derived from Microsoft Monaco Editor / VS Code (MIT License)
 * Reference: vs/editor/contrib/find/browser/replacePattern.ts & vs/base/common/search.ts
 */

function isUpperCase(str: string): boolean {
  return str.toUpperCase() === str && str.toLowerCase() !== str;
}

function isLowerCase(str: string): boolean {
  return str.toLowerCase() === str && str.toUpperCase() !== str;
}

function isCapitalized(str: string): boolean {
  if (str.length === 0) return false;
  const first = str.charAt(0);
  const rest = str.slice(1);
  return isUpperCase(first) && (rest.length === 0 || isLowerCase(rest));
}

export function buildReplaceStringWithCasePreserved(
  matches: string[] | null,
  pattern: string
): string {
  if (matches && matches[0] !== undefined && matches[0] !== '') {
    const match = matches[0];
    if (isUpperCase(match)) {
      return pattern.toUpperCase();
    } else if (isLowerCase(match)) {
      return pattern.toLowerCase();
    } else if (isCapitalized(match)) {
      return pattern.charAt(0).toUpperCase() + pattern.slice(1).toLowerCase();
    }
  }
  return pattern;
}

export class ReplacePiece {
  static staticValue(value: string): ReplacePiece {
    return new ReplacePiece(value, -1, null);
  }

  static matchIndex(index: number): ReplacePiece {
    return new ReplacePiece(null, index, null);
  }

  static caseOps(index: number, caseOps: string[]): ReplacePiece {
    return new ReplacePiece(null, index, caseOps);
  }

  readonly staticValue: string | null;
  readonly matchIndex: number;
  readonly caseOps: string[] | null;

  private constructor(staticValue: string | null, matchIndex: number, caseOps: string[] | null) {
    this.staticValue = staticValue;
    this.matchIndex = matchIndex;
    this.caseOps = caseOps;
  }
}

export class ReplacePattern {
  static fromStaticValue(value: string): ReplacePattern {
    return new ReplacePattern([ReplacePiece.staticValue(value)]);
  }

  private readonly pieces: ReplacePiece[];
  private readonly isStatic: boolean;
  private readonly staticVal: string;

  get hasReplacementPatterns(): boolean {
    return !this.isStatic;
  }

  constructor(pieces: ReplacePiece[] | null) {
    if (!pieces || pieces.length === 0) {
      this.pieces = [];
      this.isStatic = true;
      this.staticVal = '';
    } else if (pieces.length === 1 && pieces[0].staticValue !== null) {
      this.pieces = pieces;
      this.isStatic = true;
      this.staticVal = pieces[0].staticValue;
    } else {
      this.pieces = pieces;
      this.isStatic = false;
      this.staticVal = '';
    }
  }

  buildReplaceString(matches: string[] | null, preserveCase?: boolean): string {
    if (this.isStatic) {
      if (preserveCase) {
        return buildReplaceStringWithCasePreserved(matches, this.staticVal);
      }
      return this.staticVal;
    }

    let result = '';
    for (let i = 0; i < this.pieces.length; i++) {
      const piece = this.pieces[i];
      if (piece.staticValue !== null) {
        result += piece.staticValue;
        continue;
      }

      let match = ReplacePattern.substitute(piece.matchIndex, matches);
      if (piece.caseOps !== null && piece.caseOps.length > 0) {
        const repl: string[] = [];
        const lenOps = piece.caseOps.length;
        let opIdx = 0;
        for (let idx = 0; idx < match.length; idx++) {
          if (opIdx >= lenOps) {
            repl.push(match.slice(idx));
            break;
          }
          switch (piece.caseOps[opIdx]) {
            case 'U':
              repl.push(match[idx].toUpperCase());
              break;
            case 'u':
              repl.push(match[idx].toUpperCase());
              opIdx++;
              break;
            case 'L':
              repl.push(match[idx].toLowerCase());
              break;
            case 'l':
              repl.push(match[idx].toLowerCase());
              opIdx++;
              break;
            default:
              repl.push(match[idx]);
          }
        }
        match = repl.join('');
      }
      result += match;
    }
    return result;
  }

  private static substitute(matchIndex: number, matches: string[] | null): string {
    if (matches === null) {
      return '';
    }
    if (matchIndex === 0) {
      return matches[0] ?? '';
    }

    let remainder = '';
    while (matchIndex > 0) {
      if (matchIndex < matches.length) {
        const match = matches[matchIndex] || '';
        return match + remainder;
      }
      remainder = String(matchIndex % 10) + remainder;
      matchIndex = Math.floor(matchIndex / 10);
    }
    return '$' + remainder;
  }
}

export function parseReplaceString(replaceString: string): ReplacePattern {
  if (!replaceString || replaceString.length === 0) {
    return new ReplacePattern(null);
  }

  const caseOps: string[] = [];
  const result: ReplacePiece[] = [];
  let currentStaticPiece = '';

  const flushStatic = () => {
    if (currentStaticPiece.length > 0) {
      result.push(ReplacePiece.staticValue(currentStaticPiece));
      currentStaticPiece = '';
    }
  };

  for (let i = 0, len = replaceString.length; i < len; i++) {
    const ch = replaceString.charAt(i);

    if (ch === '\\') {
      i++;
      if (i >= len) break;
      const next = replaceString.charAt(i);
      switch (next) {
        case '\\':
          currentStaticPiece += '\\';
          break;
        case 'n':
          currentStaticPiece += '\n';
          break;
        case 't':
          currentStaticPiece += '\t';
          break;
        case 'u':
        case 'U':
        case 'l':
        case 'L':
          flushStatic();
          caseOps.push(next);
          break;
        case 'e':
        case 'E':
          flushStatic();
          caseOps.length = 0;
          break;
        default:
          currentStaticPiece += '\\' + next;
      }
      continue;
    }

    if (ch === '$') {
      i++;
      if (i >= len) {
        currentStaticPiece += '$';
        break;
      }
      const next = replaceString.charAt(i);
      if (next === '$') {
        currentStaticPiece += '$';
        continue;
      }
      if (next === '&') {
        flushStatic();
        result.push(
          caseOps.length > 0
            ? ReplacePiece.caseOps(0, caseOps.slice())
            : ReplacePiece.matchIndex(0)
        );
        continue;
      }
      if (next >= '0' && next <= '9') {
        let matchIndex = Number(next);
        if (i + 1 < len) {
          const next2 = replaceString.charAt(i + 1);
          if (next2 >= '0' && next2 <= '9') {
            i++;
            matchIndex = matchIndex * 10 + Number(next2);
          }
        }
        flushStatic();
        result.push(
          caseOps.length > 0
            ? ReplacePiece.caseOps(matchIndex, caseOps.slice())
            : ReplacePiece.matchIndex(matchIndex)
        );
        continue;
      }
      currentStaticPiece += '$' + next;
      continue;
    }

    if (caseOps.length > 0) {
      let transformed = ch;
      const op = caseOps[caseOps.length - 1];
      if (op === 'u') {
        transformed = ch.toUpperCase();
        caseOps.pop();
      } else if (op === 'U') {
        transformed = ch.toUpperCase();
      } else if (op === 'l') {
        transformed = ch.toLowerCase();
        caseOps.pop();
      } else if (op === 'L') {
        transformed = ch.toLowerCase();
      }
      currentStaticPiece += transformed;
    } else {
      currentStaticPiece += ch;
    }
  }

  flushStatic();
  return new ReplacePattern(result);
}
