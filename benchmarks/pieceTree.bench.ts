import { bench, describe } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { EditStack } from '@mythic/core/model/EditStack';
import { Selection } from '@mythic/core/model/Selection';
import { TextChange } from '@mythic/core/model/TextChange';
import { Range } from '@mythic/core/model/Range';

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
    }
  };
}

function makeSourceDoc(linesCount: number): string {
  const lines: string[] = new Array(linesCount);
  for (let i = 0; i < linesCount; i++) {
    lines[i] = `export const metric_${i} = computeTotal(${i}, "sample_payload_${i % 17}");`;
  }
  return lines.join('\n');
}

const DOC_5K = makeSourceDoc(5_000);
const DOC_50K = makeSourceDoc(50_000);

// Precompute deterministic lookup offsets/lines outside timed loops
const QUERY_OFFSETS = (() => {
  const rng = createRng(1337);
  const maxLen = DOC_50K.length;
  return Array.from({ length: 1000 }, () => rng.int(maxLen));
})();

const QUERY_LINES = (() => {
  const rng = createRng(4242);
  return Array.from({ length: 1000 }, () => 1 + rng.int(50_000));
})();

const RANDOM_EDITS = (() => {
  const rng = createRng(9001);
  return Array.from({ length: 500 }, () => ({
    ratio: rng.next(),
    isInsert: rng.next() < 0.65,
    text: rng.next() < 0.2 ? '\nconst extra = 1;\n' : 'x_val',
    delLen: 1 + rng.int(12)
  }));
})();

describe('PieceTree Buffer Benchmarks', () => {
  bench('load 5,000-line buffer', () => {
    const buf = new PieceTreeTextBuffer(DOC_5K, '\n');
    if (buf.getLineCount() !== 5_000) throw new Error('unexpected line count');
  });

  bench('load 50,000-line buffer', () => {
    const buf = new PieceTreeTextBuffer(DOC_50K, '\n');
    if (buf.getLineCount() !== 50_000) throw new Error('unexpected line count');
  });

  bench('append 2,000 sequential keystrokes', () => {
    const buf = new PieceTreeTextBuffer(DOC_5K, '\n');
    const chars = 'const fastResult = calculate(alpha, beta);\n';
    for (let i = 0; i < 2000; i++) {
      buf.insert(buf.getLength(), chars[i % chars.length]);
    }
  });

  bench('prepend 1,000 small edits at offset 0 (pathological left-edge)', () => {
    const buf = new PieceTreeTextBuffer(DOC_5K, '\n');
    for (let i = 0; i < 1000; i++) {
      buf.insert(0, 'a');
    }
  });

  bench('500 random mid-file inserts & deletes on 50k lines', () => {
    const buf = new PieceTreeTextBuffer(DOC_50K, '\n');
    for (const op of RANDOM_EDITS) {
      const len = buf.getLength();
      const pos = Math.floor(op.ratio * len);
      if (op.isInsert || len < 16) {
        buf.insert(pos, op.text);
      } else {
        buf.delete(pos, Math.min(op.delLen, len - pos));
      }
    }
  });

  const shared50k = new PieceTreeTextBuffer(DOC_50K, '\n');

  bench('1,000 random getPositionAt + getOffsetAt round-trips (50k lines)', () => {
    let sum = 0;
    for (const offset of QUERY_OFFSETS) {
      const pos = shared50k.getPositionAt(offset);
      sum += shared50k.getOffsetAt(pos);
    }
    if (sum < 0) throw new Error('unreachable');
  });

  bench('1,000 random getLineContent reads (50k lines)', () => {
    let total = 0;
    for (const line of QUERY_LINES) {
      total += shared50k.getLineContent(line).length;
    }
    if (total === 0) throw new Error('unreachable');
  });

  bench('realistic human typing trace (1,000 edits + undo/redo)', () => {
    const buf = new PieceTreeTextBuffer(DOC_5K, '\n');
    const stack = new EditStack(2000);
    const word = 'function computeMetric(val) {\n  return val * 2;\n}\n';
    let cursorOffset = Math.floor(buf.getLength() / 2);

    for (let i = 0; i < 1000; i++) {
      if (i % 15 === 0) {
        stack.pushStackElement();
      }
      if (i % 9 === 8 && cursorOffset > 2) {
        const delPos = cursorOffset - 1;
        const startPos = buf.getPositionAt(delPos);
        const endPos = buf.getPositionAt(cursorOffset);
        const oldText = buf.getValueInRange(new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column));
        buf.delete(delPos, 1);
        const afterPos = buf.getPositionAt(delPos);
        stack.pushEdit(
          new Selection(endPos.lineNumber, endPos.column, endPos.lineNumber, endPos.column),
          new Selection(afterPos.lineNumber, afterPos.column, afterPos.lineNumber, afterPos.column),
          new TextChange(delPos, oldText, delPos, '')
        );
        cursorOffset = delPos;
      } else {
        const ch = word[i % word.length];
        const beforePos = buf.getPositionAt(cursorOffset);
        buf.insert(cursorOffset, ch);
        const afterPos = buf.getPositionAt(cursorOffset + ch.length);
        stack.pushEdit(
          new Selection(beforePos.lineNumber, beforePos.column, beforePos.lineNumber, beforePos.column),
          new Selection(afterPos.lineNumber, afterPos.column, afterPos.lineNumber, afterPos.column),
          new TextChange(cursorOffset, '', cursorOffset, ch)
        );
        cursorOffset += ch.length;
      }
    }

    while (stack.canUndo()) {
      stack.undo(buf);
    }
    while (stack.canRedo()) {
      stack.redo(buf);
    }
  });
});
