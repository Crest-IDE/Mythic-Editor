import { describe, it, expect } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { PieceTreeBase, StringBuffer } from '@mythic/core/buffer/pieceTree/pieceTreeBase';
import {
  NodeColor,
  SENTINEL,
  TreeNode,
  calculateLF,
  calculateSize
} from '@mythic/core/buffer/pieceTree/rbTree';
import { createLineStartsFast } from '@mythic/core/buffer/pieceTree/lineStarts';
import { EditStack } from '@mythic/core/model/EditStack';
import { Selection } from '@mythic/core/model/Selection';
import { TextChange } from '@mythic/core/model/TextChange';
import { PrefixSumComputer } from '@mythic/core/model/PrefixSumComputer';
import { Range } from '@mythic/core/model/Range';

/**
 * Deterministic seeded PRNG (Mulberry32) so any fuzz failure is 100% reproducible.
 */
function createRng(seed: number) {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(maxExclusive: number): number {
      return Math.floor(this.next() * maxExclusive);
    },
    pick<T>(arr: readonly T[]): T {
      return arr[this.int(arr.length)];
    }
  };
}

/**
 * Verifies Red-Black Tree + augmented subtree metadata invariants on PieceTreeBase.
 */
function assertPieceTreeInvariants(pt: PieceTreeBase, context: string): void {
  const root = pt.root;
  if (root === SENTINEL) {
    expect(pt.getLength(), context).toBe(0);
    expect(pt.getLineCount(), context).toBe(1);
    return;
  }

  expect(root.color, `${context}: root must be black`).toBe(NodeColor.Black);

  let expectedBlackHeight: number | null = null;

  function walk(node: TreeNode, blackCount: number): void {
    if (node === SENTINEL) {
      if (expectedBlackHeight === null) {
        expectedBlackHeight = blackCount;
      } else {
        expect(blackCount, `${context}: black-height mismatch`).toBe(expectedBlackHeight);
      }
      return;
    }

    expect(node.piece.length, `${context}: piece length must be > 0`).toBeGreaterThan(0);

    if (node.color === NodeColor.Red) {
      expect(node.left.color, `${context}: red node has red left child`).toBe(NodeColor.Black);
      expect(node.right.color, `${context}: red node has red right child`).toBe(NodeColor.Black);
    }

    const actualLeftSize = calculateSize(node.left);
    const actualLeftLf = calculateLF(node.left);
    expect(node.size_left, `${context}: size_left mismatch`).toBe(actualLeftSize);
    expect(node.lf_left, `${context}: lf_left mismatch`).toBe(actualLeftLf);

    const nextBlack = blackCount + (node.color === NodeColor.Black ? 1 : 0);
    walk(node.left, nextBlack);
    walk(node.right, nextBlack);
  }

  walk(root, 0);
  expect(pt.getLength(), `${context}: total length mismatch`).toBe(calculateSize(root));
  expect(pt.getLineCount(), `${context}: total lineCount mismatch`).toBe(calculateLF(root) + 1);
}

/**
 * Snaps an offset to a valid UTF-16 character boundary in `str` so we never
 * intentionally slice through the middle of a surrogate pair in the test harness.
 */
function clampBoundary(str: string, offset: number): number {
  if (offset <= 0) return 0;
  if (offset >= str.length) return str.length;
  const code = str.charCodeAt(offset);
  if (code >= 0xdc00 && code <= 0xdfff) {
    const prev = str.charCodeAt(offset - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      return offset - 1;
    }
  }
  return offset;
}

const ASCII_TOKENS = ['a', 'b', 'c', 'x', 'y', ' ', 'const ', 'let ', '123', '\n', '()', '{}', '//hi\n'];
const UNICODE_TOKENS = ['a', 'b', '\n', ' ', '🚀', '🔥', 'नमस्ते', '世界', 'مرحبا', '⚡', 'foo\nbar'];

function getFullText(pt: PieceTreeBase): string {
  const lineCount = pt.getLineCount();
  return pt.getValueInRange(new Range(1, 1, lineCount, pt.getLineLength(lineCount) + 1));
}

function assertBufferMatchesString(
  pt: PieceTreeBase,
  expected: string,
  rng: ReturnType<typeof createRng>,
  context: string
): void {
  expect(getFullText(pt), context).toBe(expected);
  const expectedLines = expected.split('\n');
  expect(pt.getLineCount(), context).toBe(expectedLines.length);

  // Spot-check random lines + first/last line
  const linesToCheck = new Set<number>([1, expectedLines.length]);
  for (let i = 0; i < Math.min(8, expectedLines.length); i++) {
    linesToCheck.add(1 + rng.int(expectedLines.length));
  }
  for (const lineNum of linesToCheck) {
    expect(pt.getLineContent(lineNum), `${context} line ${lineNum}`).toBe(expectedLines[lineNum - 1]);
  }

  // Spot-check offset <-> position round-trips
  for (let i = 0; i < 6; i++) {
    const offset = clampBoundary(expected, rng.int(expected.length + 1));
    const pos = pt.getPositionAt(offset);
    expect(pt.getOffsetAt(pos.lineNumber, pos.column), `${context} offset=${offset}`).toBe(offset);
  }
}

describe('PieceTree Differential Fuzz & Invariants', () => {
  it('maintains RB-tree invariants and string parity across 2,500 seeded random edits', () => {
    const seed = 0x517cc1b7;
    const rng = createRng(seed);
    const pt = new PieceTreeBase([], '\n', true);
    let expected = '';

    for (let step = 0; step < 2500; step++) {
      if (expected.length === 0 || rng.next() < 0.62) {
        const pos = clampBoundary(expected, rng.int(expected.length + 1));
        const count = 1 + rng.int(4);
        let text = '';
        for (let k = 0; k < count; k++) text += rng.pick(ASCII_TOKENS);

        pt.insert(pos, text);
        expected = expected.slice(0, pos) + text + expected.slice(pos);
      } else {
        const pos = clampBoundary(expected, rng.int(expected.length));
        const end = clampBoundary(expected, Math.min(expected.length, pos + 1 + rng.int(24)));
        const delLen = Math.max(0, end - pos);
        if (delLen > 0) {
          pt.delete(pos, delLen);
          expected = expected.slice(0, pos) + expected.slice(pos + delLen);
        }
      }

      if (step % 100 === 0 || step === 2499) {
        const ctx = `seed=${seed} step=${step}`;
        assertPieceTreeInvariants(pt, ctx);
        assertBufferMatchesString(pt, expected, rng, ctx);
      }
    }
  });

  it('handles multi-chunk initialization with Unicode/surrogate pairs across 1,500 random edits', () => {
    const seed = 0x9e3779b9;
    const rng = createRng(seed);

    const chunks: StringBuffer[] = [];
    const rawChunks: string[] = [];
    for (let c = 0; c < 8; c++) {
      let s = '';
      for (let i = 0; i < 30; i++) s += rng.pick(UNICODE_TOKENS);
      rawChunks.push(s);
      chunks.push(new StringBuffer(s, createLineStartsFast(s)));
    }

    const pt = new PieceTreeBase(chunks, '\n', true);
    let expected = rawChunks.join('');
    assertPieceTreeInvariants(pt, 'initial multi-chunk');
    assertBufferMatchesString(pt, expected, rng, 'initial multi-chunk');

    for (let step = 0; step < 1500; step++) {
      if (expected.length === 0 || rng.next() < 0.6) {
        const pos = clampBoundary(expected, rng.int(expected.length + 1));
        const text = rng.pick(UNICODE_TOKENS) + rng.pick(UNICODE_TOKENS);
        pt.insert(pos, text);
        expected = expected.slice(0, pos) + text + expected.slice(pos);
      } else {
        const pos = clampBoundary(expected, rng.int(expected.length));
        const end = clampBoundary(expected, Math.min(expected.length, pos + 1 + rng.int(16)));
        const delLen = Math.max(0, end - pos);
        if (delLen > 0) {
          pt.delete(pos, delLen);
          expected = expected.slice(0, pos) + expected.slice(pos + delLen);
        }
      }

      if (step % 100 === 0 || step === 1499) {
        const ctx = `unicode seed=${seed} step=${step}`;
        assertPieceTreeInvariants(pt, ctx);
        assertBufferMatchesString(pt, expected, rng, ctx);
      }
    }
  });

  it('keeps PieceTreeTextBuffer + EditStack undo/redo 100% consistent across 1,000 fuzzed transactions', () => {
    const seed = 0x243f6a88;
    const rng = createRng(seed);
    const buffer = new PieceTreeTextBuffer('const init = 0;\n', '\n');
    const stack = new EditStack(2000);

    const history: string[] = [buffer.getText()];
    let histIdx = 0;

    for (let step = 0; step < 1000; step++) {
      const roll = rng.next();
      if (roll < 0.2 && stack.canUndo()) {
        const restored = stack.undo(buffer);
        expect(restored, `step=${step} undo returned null`).not.toBeNull();
        histIdx--;
        expect(buffer.getText(), `step=${step} undo parity`).toBe(history[histIdx]);
      } else if (roll < 0.3 && stack.canRedo()) {
        const restored = stack.redo(buffer);
        expect(restored, `step=${step} redo returned null`).not.toBeNull();
        histIdx++;
        expect(buffer.getText(), `step=${step} redo parity`).toBe(history[histIdx]);
      } else {
        // Close transaction before every fuzzed edit so each maps 1:1 to history snapshot
        stack.pushStackElement();
        const curText = buffer.getText();
        const startOffset = clampBoundary(curText, rng.int(curText.length + 1));
        const maxDel = Math.min(20, curText.length - startOffset);
        const endOffset = clampBoundary(curText, startOffset + (maxDel > 0 && rng.next() < 0.45 ? rng.int(maxDel + 1) : 0));

        const startPos = buffer.getPositionAt(startOffset);
        const endPos = buffer.getPositionAt(endOffset);
        const oldText = curText.slice(startOffset, endOffset);
        const newText = rng.next() < 0.75 ? rng.pick(ASCII_TOKENS) + rng.pick(ASCII_TOKENS) : '';
        if (oldText.length === 0 && newText.length === 0) continue;

        const range = new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
        const beforeSel = new Selection(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
        buffer.applyEdit(range, newText);
        const afterPos = buffer.getPositionAt(startOffset + newText.length);
        const afterSel = new Selection(afterPos.lineNumber, afterPos.column, afterPos.lineNumber, afterPos.column);

        stack.pushEdit(beforeSel, afterSel, new TextChange(startOffset, oldText, startOffset, newText));

        const nextText = curText.slice(0, startOffset) + newText + curText.slice(endOffset);
        history.splice(histIdx + 1);
        history.push(nextText);
        histIdx++;
        expect(buffer.getText(), `step=${step} edit parity`).toBe(nextText);
      }
    }

    // Drain remaining undo stack all the way back to initial text
    while (stack.canUndo()) {
      stack.undo(buffer);
      histIdx--;
      expect(buffer.getText()).toBe(history[histIdx]);
    }
    expect(histIdx).toBe(0);
  });

  it('maintains PrefixSumComputer parity across 1,500 random set/insert/remove operations', () => {
    const seed = 0x85ebca6b;
    const rng = createRng(seed);
    const ref: number[] = Array.from({ length: 100 }, () => 1 + rng.int(4));
    const psc = new PrefixSumComputer(new Uint32Array(ref));

    for (let step = 0; step < 1500; step++) {
      const op = rng.next();
      if (op < 0.5 && ref.length > 0) {
        const idx = rng.int(ref.length);
        const val = 1 + rng.int(6);
        ref[idx] = val;
        psc.setValue(idx, val);
      } else if (op < 0.8 || ref.length <= 5) {
        const idx = rng.int(ref.length + 1);
        const count = 1 + rng.int(4);
        const vals = Array.from({ length: count }, () => 1 + rng.int(5));
        ref.splice(idx, 0, ...vals);
        psc.insertValues(idx, vals);
      } else {
        const idx = rng.int(ref.length - 1);
        const count = 1 + rng.int(Math.min(4, ref.length - idx));
        ref.splice(idx, count);
        psc.removeValues(idx, count);
      }

      if (step % 75 === 0 || step === 1499) {
        const expectedTotal = ref.reduce((a, b) => a + b, 0);
        expect(psc.getCount(), `step=${step}`).toBe(ref.length);
        expect(psc.getTotalSum(), `step=${step}`).toBe(expectedTotal);

        if (expectedTotal > 0) {
          const targetLine = 1 + rng.int(expectedTotal);
          let acc = 0;
          let expectedModelLine = 1;
          let expectedOutIdx = 0;
          for (let i = 0; i < ref.length; i++) {
            if (targetLine <= acc + ref[i]) {
              expectedModelLine = i + 1;
              expectedOutIdx = targetLine - acc - 1;
              break;
            }
            acc += ref[i];
          }
          expect(psc.getLocationAtViewLine(targetLine), `step=${step} viewLine=${targetLine}`).toEqual({
            modelLineNumber: expectedModelLine,
            outputLineIndex: expectedOutIdx,
            isFirstViewLine: expectedOutIdx === 0
          });
        }
      }
    }
  });
});
