/**
 * Mythic Editor - Myers Diff Engine (Line + Inline Character Diff)
 *
 * Pure ES2022 implementation with zero DOM dependencies:
 * 1. O(N) common prefix/suffix trimming
 * 2. Myers O(ND) shortest edit script for line-level hunks
 * 3. Sub-line character/word diff for modified line pairs
 * 4. Unified inline diff builder for mobile-first narrow viewports
 */

export type DiffChangeKind = 'insert' | 'delete' | 'modify';

export interface ICharDiffChange {
  originalLineNumber: number;
  originalStartColumn: number;
  originalEndColumn: number;
  modifiedLineNumber: number;
  modifiedStartColumn: number;
  modifiedEndColumn: number;
}

export interface IDiffChange {
  kind: DiffChangeKind;
  /** 1-based start line in original (for pure insert, line after which insert occurs, or 1). */
  originalStartLineNumber: number;
  /** 1-based inclusive end line in original (< originalStartLineNumber when pure insert). */
  originalEndLineNumber: number;
  /** 1-based start line in modified (for pure delete, line after which delete occurs, or 1). */
  modifiedStartLineNumber: number;
  /** 1-based inclusive end line in modified (< modifiedStartLineNumber when pure delete). */
  modifiedEndLineNumber: number;
  charChanges?: ICharDiffChange[];
}

export interface IDiffResult {
  changes: IDiffChange[];
  addedLines: number;
  removedLines: number;
  hunks: number;
}

export interface IInlineDiffLine {
  type: 'context' | 'added' | 'removed';
  text: string;
  originalLineNumber: number | null;
  modifiedLineNumber: number | null;
  hunkIndex: number | null;
}

interface RawOp {
  type: 'equal' | 'delete' | 'insert';
  origIdx: number;
  modIdx: number;
}

const MAX_MYERS_EDIT_DISTANCE = 2500;
const MAX_CHAR_DIFF_LENGTH = 2000;

function splitNormalizedLines(text: string): string[] {
  if (text.length === 0) return [''];
  return text.replace(/\r\n|\r/g, '\n').split('\n');
}

/**
 * Core Myers O(ND) edit script on generic indexable sequences.
 * Falls back to a single replace block if edit distance exceeds `maxD`.
 */
function myersSequenceDiff<T>(
  a: readonly T[],
  b: readonly T[],
  maxD: number = MAX_MYERS_EDIT_DISTANCE
): RawOp[] {
  const n = a.length;
  const m = b.length;

  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return Array.from({ length: m }, (_, j) => ({ type: 'insert' as const, origIdx: 0, modIdx: j }));
  }
  if (m === 0) {
    return Array.from({ length: n }, (_, i) => ({ type: 'delete' as const, origIdx: i, modIdx: 0 }));
  }

  const max = Math.min(n + m, maxD);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace: Int32Array[] = [];

  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const kIdx = offset + k;
      let x: number;
      if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
        x = v[kIdx + 1];
      } else {
        x = v[kIdx - 1] + 1;
      }
      let y = x - k;

      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }

      v[kIdx] = x;

      if (x >= n && y >= m) {
        return backtrackMyers(trace, n, m, offset);
      }
    }
  }

  // Fallback for huge completely divergent inputs: delete all + insert all
  const ops: RawOp[] = [];
  for (let i = 0; i < n; i++) ops.push({ type: 'delete', origIdx: i, modIdx: 0 });
  for (let j = 0; j < m; j++) ops.push({ type: 'insert', origIdx: n, modIdx: j });
  return ops;
}

function backtrackMyers(trace: Int32Array[], n: number, m: number, offset: number): RawOp[] {
  const ops: RawOp[] = [];
  let x = n;
  let y = m;

  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d];
    const k = x - y;
    const kIdx = offset + k;

    let prevK: number;
    if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }

    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ type: 'equal', origIdx: x, modIdx: y });
    }

    if (d > 0) {
      if (x === prevX) {
        y--;
        ops.push({ type: 'insert', origIdx: x, modIdx: y });
      } else {
        x--;
        ops.push({ type: 'delete', origIdx: x, modIdx: y });
      }
    }
  }

  ops.reverse();
  return ops;
}

/**
 * Computes character-level changed column spans between two single lines.
 */
export function computeCharDiff(
  originalLine: string,
  modifiedLine: string,
  originalLineNumber: number = 1,
  modifiedLineNumber: number = 1
): ICharDiffChange[] {
  if (originalLine === modifiedLine) return [];
  if (originalLine.length > MAX_CHAR_DIFF_LENGTH || modifiedLine.length > MAX_CHAR_DIFF_LENGTH) {
    return [
      {
        originalLineNumber,
        originalStartColumn: 1,
        originalEndColumn: originalLine.length + 1,
        modifiedLineNumber,
        modifiedStartColumn: 1,
        modifiedEndColumn: modifiedLine.length + 1
      }
    ];
  }

  let prefix = 0;
  const minLen = Math.min(originalLine.length, modifiedLine.length);
  while (prefix < minLen && originalLine.charCodeAt(prefix) === modifiedLine.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    originalLine.charCodeAt(originalLine.length - 1 - suffix) ===
      modifiedLine.charCodeAt(modifiedLine.length - 1 - suffix)
  ) {
    suffix++;
  }

  const origMid = originalLine.slice(prefix, originalLine.length - suffix);
  const modMid = modifiedLine.slice(prefix, modifiedLine.length - suffix);

  if (origMid.length === 0 && modMid.length === 0) return [];

  const ops = myersSequenceDiff(origMid.split(''), modMid.split(''), 800);
  const results: ICharDiffChange[] = [];

  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === 'equal') {
      i++;
      continue;
    }

    let origStart: number | null = null;
    let origEnd = 0;
    let modStart: number | null = null;
    let modEnd = 0;

    while (i < ops.length && ops[i].type !== 'equal') {
      const op = ops[i];
      if (op.type === 'delete') {
        if (origStart === null) origStart = op.origIdx;
        origEnd = op.origIdx + 1;
      } else {
        if (modStart === null) modStart = op.modIdx;
        modEnd = op.modIdx + 1;
      }
      i++;
    }

    const oStartCol = prefix + (origStart ?? 0) + 1;
    const oEndCol = origStart !== null ? prefix + origEnd + 1 : oStartCol;
    const mStartCol = prefix + (modStart ?? 0) + 1;
    const mEndCol = modStart !== null ? prefix + modEnd + 1 : mStartCol;

    results.push({
      originalLineNumber,
      originalStartColumn: oStartCol,
      originalEndColumn: oEndCol,
      modifiedLineNumber,
      modifiedStartColumn: mStartCol,
      modifiedEndColumn: mEndCol
    });
  }

  return results;
}

/**
 * Computes line-level diff hunks and summary statistics between two line arrays.
 */
export function computeLineDiff(
  originalLines: readonly string[],
  modifiedLines: readonly string[],
  options: { computeCharChanges?: boolean } = {}
): IDiffResult {
  const computeChars = options.computeCharChanges ?? true;

  let prefix = 0;
  const minLines = Math.min(originalLines.length, modifiedLines.length);
  while (prefix < minLines && originalLines[prefix] === modifiedLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLines - prefix &&
    originalLines[originalLines.length - 1 - suffix] ===
      modifiedLines[modifiedLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const origMid = originalLines.slice(prefix, originalLines.length - suffix);
  const modMid = modifiedLines.slice(prefix, modifiedLines.length - suffix);

  if (origMid.length === 0 && modMid.length === 0) {
    return { changes: [], addedLines: 0, removedLines: 0, hunks: 0 };
  }

  const ops = myersSequenceDiff(origMid, modMid);
  const changes: IDiffChange[] = [];
  let addedLines = 0;
  let removedLines = 0;

  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].type === 'equal') {
      idx++;
      continue;
    }

    let delCount = 0;
    let insCount = 0;
    const firstDelOrig = ops[idx].origIdx;
    const firstInsMod = ops[idx].modIdx;
    let lastOrigBefore = ops[idx].origIdx;
    let lastModBefore = ops[idx].modIdx;

    while (idx < ops.length && ops[idx].type !== 'equal') {
      if (ops[idx].type === 'delete') {
        delCount++;
      } else {
        insCount++;
      }
      idx++;
    }

    removedLines += delCount;
    addedLines += insCount;

    if (delCount > 0 && insCount > 0) {
      const origStart = prefix + firstDelOrig + 1;
      const origEnd = origStart + delCount - 1;
      const modStart = prefix + firstInsMod + 1;
      const modEnd = modStart + insCount - 1;

      let charChanges: ICharDiffChange[] | undefined;
      if (computeChars) {
        charChanges = [];
        const paired = Math.min(delCount, insCount);
        for (let p = 0; p < paired; p++) {
          const origLineNum = origStart + p;
          const modLineNum = modStart + p;
          charChanges.push(
            ...computeCharDiff(
              originalLines[origLineNum - 1],
              modifiedLines[modLineNum - 1],
              origLineNum,
              modLineNum
            )
          );
        }
      }

      changes.push({
        kind: 'modify',
        originalStartLineNumber: origStart,
        originalEndLineNumber: origEnd,
        modifiedStartLineNumber: modStart,
        modifiedEndLineNumber: modEnd,
        charChanges
      });
    } else if (insCount > 0) {
      const modStart = prefix + firstInsMod + 1;
      const modEnd = modStart + insCount - 1;
      const origAnchor = prefix + lastOrigBefore;
      changes.push({
        kind: 'insert',
        originalStartLineNumber: origAnchor,
        originalEndLineNumber: origAnchor - 1,
        modifiedStartLineNumber: modStart,
        modifiedEndLineNumber: modEnd
      });
    } else if (delCount > 0) {
      const origStart = prefix + firstDelOrig + 1;
      const origEnd = origStart + delCount - 1;
      const modAnchor = prefix + lastModBefore;
      changes.push({
        kind: 'delete',
        originalStartLineNumber: origStart,
        originalEndLineNumber: origEnd,
        modifiedStartLineNumber: modAnchor,
        modifiedEndLineNumber: modAnchor - 1
      });
    }
  }

  return {
    changes,
    addedLines,
    removedLines,
    hunks: changes.length
  };
}

/**
 * Convenience wrapper computing a full diff directly from two document strings.
 */
export function computeDiff(
  originalText: string,
  modifiedText: string,
  options: { computeCharChanges?: boolean } = {}
): IDiffResult {
  if (originalText === modifiedText) {
    return { changes: [], addedLines: 0, removedLines: 0, hunks: 0 };
  }
  return computeLineDiff(
    splitNormalizedLines(originalText),
    splitNormalizedLines(modifiedText),
    options
  );
}

/**
 * Builds a unified inline line sequence for mobile/narrow inline diff rendering.
 */
export function buildInlineUnifiedDiff(
  originalLines: readonly string[],
  modifiedLines: readonly string[],
  changes: readonly IDiffChange[]
): IInlineDiffLine[] {
  const out: IInlineDiffLine[] = [];
  let origCursor = 1;
  let modCursor = 1;

  for (let h = 0; h < changes.length; h++) {
    const hunk = changes[h];

    // Emit unchanged context lines before this hunk
    const nextOrigStop =
      hunk.kind === 'insert'
        ? hunk.originalStartLineNumber + 1
        : hunk.originalStartLineNumber;
    while (origCursor < nextOrigStop && origCursor <= originalLines.length && modCursor <= modifiedLines.length) {
      out.push({
        type: 'context',
        text: modifiedLines[modCursor - 1],
        originalLineNumber: origCursor,
        modifiedLineNumber: modCursor,
        hunkIndex: null
      });
      origCursor++;
      modCursor++;
    }

    // Emit removed lines
    if (hunk.originalEndLineNumber >= hunk.originalStartLineNumber) {
      for (let ln = hunk.originalStartLineNumber; ln <= hunk.originalEndLineNumber; ln++) {
        out.push({
          type: 'removed',
          text: originalLines[ln - 1] ?? '',
          originalLineNumber: ln,
          modifiedLineNumber: null,
          hunkIndex: h
        });
      }
      origCursor = hunk.originalEndLineNumber + 1;
    }

    // Emit added lines
    if (hunk.modifiedEndLineNumber >= hunk.modifiedStartLineNumber) {
      for (let ln = hunk.modifiedStartLineNumber; ln <= hunk.modifiedEndLineNumber; ln++) {
        out.push({
          type: 'added',
          text: modifiedLines[ln - 1] ?? '',
          originalLineNumber: null,
          modifiedLineNumber: ln,
          hunkIndex: h
        });
      }
      modCursor = hunk.modifiedEndLineNumber + 1;
    }
  }

  // Trailing context lines
  while (modCursor <= modifiedLines.length) {
    out.push({
      type: 'context',
      text: modifiedLines[modCursor - 1],
      originalLineNumber: origCursor <= originalLines.length ? origCursor : null,
      modifiedLineNumber: modCursor,
      hunkIndex: null
    });
    origCursor++;
    modCursor++;
  }

  return out;
}
