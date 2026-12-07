import { describe, it, expect } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { Position } from '@mythic/core/model/Position';
import { EditorView } from '@mythic/view/EditorView';
import { LineBreaksComputer } from '@mythic/core/model/LineBreaksComputer';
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

describe('Round 2 Differential Fuzzing (ViewDecorations, Folding+Wrap+Nav)', () => {
  it('1b. ViewDecorations aligns decoration top/width with view lines under wordWrap and folding', () => {
    setupMockDom({ width: 280, height: 400 });
    const lines = [
      'function alpha() {',
      '  const x = 1;',
      '  const y = 2;',
      '}',
      'const longWrappedTarget = "0123456789_0123456789_0123456789_0123456789";',
      'const afterLine = "highlight_me";'
    ];
    const buf = new PieceTreeTextBuffer(lines.join('\n'), '\n');
    const mount = (globalThis as any).document.createElement('div');
    const ed = new EditorView(mount, buf, {
      languageId: 'typescript',
      wordWrap: 'wordWrapColumn',
      wordWrapColumn: 20,
      folding: true
    });

    // Fold lines 1..4 (hides 2,3,4)
    ed.foldAt(1);
    // Add wholeLine: false squiggle and a line decoration on model line 6
    ed.setDecorations('diff-test', 'k', [
      { startLineNumber: 6, startColumn: 7, endColumn: 16, kind: 'underline', wholeLine: false, color: 'red' },
      { line: 6, kind: 'line', wholeLine: true, color: 'rgba(0,255,0,0.2)' }
    ]);
    ed.render();

    const startViewPos = ed.convertModelPositionToViewPosition(new Position(6, 1), 'right');
    const endViewPos = ed.convertModelPositionToViewPosition(
      new Position(6, buf.getLineLength(6) + 1),
      'left'
    );
    const expectedLineTops = new Set<string>();
    for (let vl = startViewPos.lineNumber; vl <= endViewPos.lineNumber; vl++) {
      const top = (ed as any).linesCollection.getLineElement(vl)?.style?.top;
      expect(top).toBeDefined();
      expectedLineTops.add(top);
    }

    const squiggleStartView = ed.convertModelPositionToViewPosition(new Position(6, 7), 'right');
    const expectedSquiggleTop = (ed as any).linesCollection.getLineElement(squiggleStartView.lineNumber)?.style?.top;

    const decoLayer = (ed as any).viewDecorations.element;
    const decoTops = decoLayer.childNodes.map((n: any) => ({ className: n.className, top: n.style.top }));

    expect(decoTops.length).toBeGreaterThan(0);
    for (const d of decoTops) {
      if (d.className === 'mythic-deco-line') {
        expect(expectedLineTops.has(d.top), `deco ${d.className} top=${d.top} should match wrapped view line tops ${Array.from(expectedLineTops).join(',')}`).toBe(true);
      } else {
        expect(d.top, `deco ${d.className} top should match view line top (${expectedSquiggleTop})`).toBe(
          expectedSquiggleTop
        );
      }
    }
  });

  it('3. Folding + wordWrap:on + Arrow Navigation + Editing Fuzzing keeps cursor off hidden lines and view line count exact', () => {
    setupMockDom({ width: 320, height: 480 });
    const rng = createRng(0x31415926);

    const code = [
      'function first(a, b) {',
      '  if (a > 0) {',
      '    const msg = "this is a very long wrapped string inside a nested block";',
      '    return msg + b;',
      '  }',
      '  return "ok";',
      '}',
      'function second() {',
      '  for (let i = 0; i < 10; i++) {',
      '    console.log("iteration_" + i + "_extra_padding_to_wrap_line");',
      '  }',
      '}'
    ].join('\n');

    const buf = new PieceTreeTextBuffer(code, '\n');
    const mount = (globalThis as any).document.createElement('div');
    const ed = new EditorView(mount, buf, {
      languageId: 'typescript',
      wordWrap: 'on',
      folding: true
    });

    const ops = [
      'foldAt',
      'unfoldAt',
      'foldAll',
      'unfoldAll',
      'UP',
      'DOWN',
      'LEFT',
      'RIGHT',
      'BACKSPACE',
      'DELETE',
      'ENTER',
      'type',
      'undo',
      'redo'
    ] as const;

    for (let step = 0; step < 250; step++) {
      const op = rng.pick(ops);
      const targetLine = 1 + rng.int(buf.getLineCount());

      if (op === 'foldAt') ed.foldAt(targetLine);
      else if (op === 'unfoldAt') ed.unfoldAt(targetLine);
      else if (op === 'foldAll') ed.foldAll();
      else if (op === 'unfoldAll') ed.unfoldAll();
      else if (op === 'UP' || op === 'DOWN' || op === 'LEFT' || op === 'RIGHT') ed.handleKey(op);
      else if (op === 'BACKSPACE' || op === 'DELETE' || op === 'ENTER') ed.handleKey(op);
      else if (op === 'type') ed.typeText(rng.pick(['a', ' ', 'x', '(', ')', '🔥']));
      else if (op === 'undo') ed.undo();
      else if (op === 'redo') ed.redo();

      const pos = ed.getPosition();
      expect(
        ed.isLineHidden(pos.lineNumber),
        `step=${step} (${op}): cursor landed on hidden line ${pos.lineNumber}`
      ).toBe(false);

      // Compute expected total view lines directly from visible model lines + LineBreaksComputer
      const wrapCol = ed.computeWrappingColumn();
      const tabSize = ed.getTabSize();
      let expectedViewLines = 0;
      for (let l = 1; l <= buf.getLineCount(); l++) {
        if (ed.isLineHidden(l)) continue;
        const b = LineBreaksComputer.createLineBreaks(l, buf.getLineContent(l), tabSize, wrapCol, 'same', 'normal');
        expectedViewLines += b ? b.breakOffsets.length : 1;
      }

      expect(ed.getTotalViewLines(), `step=${step} (${op}) totalViewLines`).toBe(expectedViewLines);
    }
  });
});
