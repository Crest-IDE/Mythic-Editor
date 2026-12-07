import { describe, it, expect } from 'vitest';
import { computeLineDiff, buildInlineUnifiedDiff } from '@mythic/core/diff/MyersDiff';
import { DiffEditorView } from '@mythic/view/DiffEditorView';
import { setupMockDom } from '../helpers/mockDom';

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
 * Independent reference DP LCS length for line arrays so we can verify
 * MyersDiff minimality (exact LCS parity when within MAX_MYERS_EDIT_DISTANCE).
 */
function referenceLcsLength(a: readonly string[], b: readonly string[]): number {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }
  return dp[0][0];
}

function applyHunksToLines(origLines: readonly string[], modLines: readonly string[], res: ReturnType<typeof computeLineDiff>): string[] {
  const out: string[] = [];
  let origCursor = 1;

  for (const h of res.changes) {
    const stopOrig = h.kind === 'insert' ? h.originalStartLineNumber + 1 : h.originalStartLineNumber;
    while (origCursor < stopOrig) {
      out.push(origLines[origCursor - 1]);
      origCursor++;
    }
    if (h.originalEndLineNumber >= h.originalStartLineNumber) {
      origCursor = h.originalEndLineNumber + 1;
    }
    if (h.modifiedEndLineNumber >= h.modifiedStartLineNumber) {
      for (let ln = h.modifiedStartLineNumber; ln <= h.modifiedEndLineNumber; ln++) {
        out.push(modLines[ln - 1]);
      }
    }
  }

  while (origCursor <= origLines.length) {
    out.push(origLines[origCursor - 1]);
    origCursor++;
  }
  return out;
}

describe('Round 3 Differential Fuzzing: MyersDiff & DiffEditorView', () => {
  it('MyersDiff matches exact DP LCS edit distance and reconstructs modified lines across 300 random docs', () => {
    const rng = createRng(0xbeef1234);
    const vocab = [
      'const a = 1;',
      'const b = 2;',
      'function foo(x) {',
      '  return x + 1;',
      '}',
      '',
      'console.log("hi");',
      'const emoji = "🚀🔥";',
      '// comment'
    ];

    for (let trial = 0; trial < 300; trial++) {
      const origLen = rng.int(22);
      const origLines = Array.from({ length: origLen }, () => rng.pick(vocab));
      if (origLines.length === 0) origLines.push('');

      // Derive modifiedLines via random line edits + char tweaks
      const modLines = [...origLines];
      const numEdits = rng.int(7);
      for (let e = 0; e < numEdits; e++) {
        const op = rng.int(3);
        if (op === 0 && modLines.length > 0) {
          modLines.splice(rng.int(modLines.length), 1);
        } else if (op === 1) {
          modLines.splice(rng.int(modLines.length + 1), 0, rng.pick(vocab));
        } else if (modLines.length > 0) {
          const idx = rng.int(modLines.length);
          modLines[idx] = modLines[idx] + '_mod' + rng.int(5);
        }
      }
      if (modLines.length === 0) modLines.push('');

      const diff = computeLineDiff(origLines, modLines, { computeCharChanges: true });
      const lcs = referenceLcsLength(origLines, modLines);
      const expectedEditOps = (origLines.length - lcs) + (modLines.length - lcs);

      expect(diff.removedLines + diff.addedLines, `trial=${trial} minimality`).toBe(expectedEditOps);
      expect(diff.removedLines, `trial=${trial} removedLines`).toBe(origLines.length - lcs);
      expect(diff.addedLines, `trial=${trial} addedLines`).toBe(modLines.length - lcs);

      // Reconstructing modifiedLines from hunks + origLines must be exact
      const reconstructed = applyHunksToLines(origLines, modLines, diff);
      expect(reconstructed, `trial=${trial} hunk reconstruction`).toEqual(modLines);

      // Inline unified diff lines: removed+context must equal origLines, added+context must equal modLines
      const inline = buildInlineUnifiedDiff(origLines, modLines, diff.changes);
      const inlineOrig = inline.filter(l => l.type !== 'added').map(l => l.text);
      const inlineMod = inline.filter(l => l.type !== 'removed').map(l => l.text);
      expect(inlineOrig, `trial=${trial} inline orig`).toEqual(origLines);
      expect(inlineMod, `trial=${trial} inline mod`).toEqual(modLines);
    }
  });

  it('DiffEditorView revertChange(hunk) + undo/redo works for every single hunk (insert, delete, modify) across 60 random pairs', () => {
    setupMockDom({ width: 900, height: 600 });
    const rng = createRng(0xfeed9876);
    const linesPool = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', ''];

    for (let trial = 0; trial < 60; trial++) {
      const origArr = Array.from({ length: 1 + rng.int(10) }, () => rng.pick(linesPool));
      const modArr = [...origArr];
      const ops = 1 + rng.int(5);
      for (let o = 0; o < ops; o++) {
        const op = rng.int(3);
        if (op === 0 && modArr.length > 0) {
          modArr.splice(rng.int(modArr.length), 1);
        } else if (op === 1) {
          modArr.splice(rng.int(modArr.length + 1), 0, rng.pick(linesPool) + '_new');
        } else if (modArr.length > 0) {
          const i = rng.int(modArr.length);
          modArr[i] = modArr[i] + '_edit';
        }
      }

      const origText = origArr.join('\n');
      const modText = modArr.join('\n');

      const mount = (globalThis as any).document.createElement('div');
      mount.clientWidth = 900;
      const diffView = new DiffEditorView(mount, {
        originalText: origText,
        modifiedText: modText,
        renderSideBySide: true
      });

      // Revert all hunks from index 0 repeatedly until 0 hunks remain
      let safety = 0;
      while (diffView.getChanges().length > 0 && safety < 20) {
        safety++;
        const beforeText = diffView.getModifiedText();
        const hunkKind = diffView.getChanges()[0].kind;
        const ok = diffView.revertChange(0);
        expect(ok, `trial=${trial} revert ${hunkKind}`).toBe(true);

        // Undo must restore beforeText, redo must re-apply revert
        expect(diffView.modifiedEditor.undo(), `trial=${trial} undo after revert`).toBe(true);
        expect(diffView.getModifiedText(), `trial=${trial} undo text`).toBe(beforeText);
        expect(diffView.modifiedEditor.redo(), `trial=${trial} redo after revert`).toBe(true);
        diffView.recomputeDiff();
      }

      expect(diffView.getModifiedText(), `trial=${trial} full revert parity`).toBe(origText);
      expect(diffView.getChanges().length, `trial=${trial} 0 hunks after full revert`).toBe(0);
      diffView.dispose();
    }
  });
});
