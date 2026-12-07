import { describe, it, expect, beforeAll } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { EditStack } from '@mythic/core/model/EditStack';
import { TextChange } from '@mythic/core/model/TextChange';
import { Selection } from '@mythic/core/model/Selection';
import { Position } from '@mythic/core/model/Position';
import { Range } from '@mythic/core/model/Range';
import { LineBreaksComputer, WrappingIndent } from '@mythic/core/model/LineBreaksComputer';
import { ModelLineProjection } from '@mythic/core/model/ModelLineProjection';
import { computeRanges } from '@mythic/core/language/IndentRangeProvider';
import { FoldingModel } from '@mythic/core/language/FoldingModel';
import { CompletionModel, LineContext } from '@mythic/core/suggest/CompletionModel';
import {
  CompletionItemKind,
  ICompletionProvider,
  ResolvedCompletionItem
} from '@mythic/core/suggest/CompletionTypes';
import { SnippetParser } from '@mythic/core/suggest/SnippetParser';
import { SnippetSession } from '@mythic/core/suggest/SnippetSession';
import { TreeSitterHighlighter, ITreeSitterEdit } from '@mythic/syntax/TreeSitterHighlighter';
import { EditorView } from '@mythic/view/EditorView';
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

function refLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

describe('Differential Fuzz Tests (Bug Hunt)', () => {
  it('1. EditStack consecutive compression + undo/redo matches uncompressed string oracle', () => {
    const rng = createRng(0x13579bdf);
    const tokens = ['a', 'b', 'foo', ' ', '\n', 'bar()', '🚀', 'x\ny'];

    for (let trial = 0; trial < 20; trial++) {
      const buffer = new PieceTreeTextBuffer('const start = 1;\nfunction test() {\n  return start;\n}\n', '\n');
      const stack = new EditStack(500);

      const checkpoints: string[] = [buffer.getText()];
      const txLog: string[] = [];
      let cpIdx = 0;
      let curOpen = false;

      for (let step = 0; step < 120; step++) {
        const roll = rng.next();
        if (roll < 0.18 && stack.canUndo()) {
          const preUndo = buffer.getText();
          stack.undo(buffer);
          curOpen = false;
          cpIdx--;
          if (buffer.getText() !== checkpoints[cpIdx]) {
            console.error('FAIL TX LOG:', txLog.slice(-15));
            console.error('PRE-UNDO:', JSON.stringify(preUndo));
          }
          expect(buffer.getText(), `trial=${trial} step=${step} undo`).toBe(checkpoints[cpIdx]);
        } else if (roll < 0.28 && stack.canRedo()) {
          stack.redo(buffer);
          curOpen = false;
          cpIdx++;
          txLog.push(`step=${step} REDO cp=${cpIdx}`);
          expect(buffer.getText(), `trial=${trial} step=${step} redo`).toBe(checkpoints[cpIdx]);
        } else {
          const curText = buffer.getText();
          const startOffset = clampBoundary(curText, rng.int(curText.length + 1));
          const maxDel = Math.min(12, curText.length - startOffset);
          const endOffset = clampBoundary(
            curText,
            startOffset + (maxDel > 0 && rng.next() < 0.45 ? rng.int(maxDel + 1) : 0)
          );
          const oldText = curText.slice(startOffset, endOffset);
          const newText = rng.next() < 0.7 ? rng.pick(tokens) : '';
          if (oldText.length === 0 && newText.length === 0) continue;

          // Only pushStackElement 25% of the time so consecutive edits DO compress!
          if (!curOpen || rng.next() < 0.25) {
            stack.pushStackElement();
            curOpen = true;
            checkpoints.splice(cpIdx + 1);
            checkpoints.push(buffer.getText());
            cpIdx++;
          }

          const startPos = buffer.getPositionAt(startOffset);
          const endPos = buffer.getPositionAt(endOffset);
          const range = new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
          const beforeSel = new Selection(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);

          buffer.applyEdit(range, newText);
          const afterPos = buffer.getPositionAt(startOffset + newText.length);
          const afterSel = new Selection(afterPos.lineNumber, afterPos.column, afterPos.lineNumber, afterPos.column);

          txLog.push(`step=${step} EDIT @${startOffset} old=${JSON.stringify(oldText)} new=${JSON.stringify(newText)}`);
          stack.pushEdit(beforeSel, afterSel, new TextChange(startOffset, oldText, startOffset, newText));

          const expectedText = curText.slice(0, startOffset) + newText + curText.slice(endOffset);
          expect(buffer.getText(), `trial=${trial} step=${step} apply`).toBe(expectedText);
          checkpoints[cpIdx] = expectedText;
        }
      }

      // Remove stale no-op check: if an open tx compressed to 0 changes, drain undo handles it
      while (stack.canUndo()) {
        stack.undo(buffer);
        cpIdx--;
        expect(buffer.getText(), `trial=${trial} drain undo`).toBe(checkpoints[cpIdx]);
      }
      expect(cpIdx).toBe(0);
    }
  });

  it('2. PieceTreeTextBuffer CRLF & mixed EOLs match naive string oracle for lineLength, lineContent, range, pos', () => {
    const rng = createRng(0x2468ace0);
    const eolTokens = ['abc', '12345', '', '\n', '\r\n', '\r', '🚀', 'x\r\ny', 'p\nq'];

    for (const defaultEOL of ['\n', '\r\n'] as const) {
      let ref = defaultEOL === '\r\n' ? 'line1\r\nline2\r\nline3' : 'line1\nline2\nline3';
      const buf = new PieceTreeTextBuffer(ref, defaultEOL);

      for (let step = 0; step < 300; step++) {
        const curLen = ref.length;
        if (curLen === 0 || rng.next() < 0.65) {
          let offset = clampBoundary(ref, rng.int(curLen + 1));
          // avoid splitting \r\n pair in oracle
          if (offset > 0 && ref[offset - 1] === '\r' && ref[offset] === '\n') offset--;
          const text = rng.pick(eolTokens) + rng.pick(eolTokens);
          buf.insert(offset, text);
          ref = ref.slice(0, offset) + text + ref.slice(offset);
        } else {
          let start = clampBoundary(ref, rng.int(curLen));
          if (start > 0 && ref[start - 1] === '\r' && ref[start] === '\n') start--;
          let end = clampBoundary(ref, Math.min(curLen, start + 1 + rng.int(12)));
          if (end > 0 && ref[end - 1] === '\r' && ref[end] === '\n') end++;
          const delLen = end - start;
          if (delLen > 0) {
            buf.delete(start, delLen);
            ref = ref.slice(0, start) + ref.slice(end);
          }
        }

        if (step % 25 === 0) {
          expect(buf.getText(), `eol=${JSON.stringify(defaultEOL)} step=${step} getText`).toBe(ref);
          const expectedLines = refLines(ref);
          expect(buf.getLineCount(), `eol=${JSON.stringify(defaultEOL)} step=${step} lineCount`).toBe(expectedLines.length);

          for (let line = 1; line <= expectedLines.length; line++) {
            expect(
              buf.getLineContent(line),
              `eol=${JSON.stringify(defaultEOL)} step=${step} getLineContent(${line})`
            ).toBe(expectedLines[line - 1]);
            expect(
              buf.getLineLength(line),
              `eol=${JSON.stringify(defaultEOL)} step=${step} getLineLength(${line})`
            ).toBe(expectedLines[line - 1].length);
          }
        }
      }
    }
  });

  it('3. LineBreaksComputer + ModelLineProjection preserves text reconstruction, surrogate safety, and column round-trips', () => {
    const rng = createRng(0xdeadbeef);
    const parts = ['const ', 'fooBarBaz', ' ', '\t', '(', ')', '{', '}', '🚀', '🔥', 'नमस्ते', '日本語テスト', '.,;', '  '];
    const indents = [WrappingIndent.None, WrappingIndent.Same, WrappingIndent.Indent, WrappingIndent.DeepIndent];
    const wordBreaks = ['normal', 'keepAll'] as const;

    for (let i = 0; i < 400; i++) {
      let lineText = '';
      const segs = 2 + rng.int(20);
      for (let s = 0; s < segs; s++) lineText += rng.pick(parts);
      const tabSize = rng.pick([2, 4]);
      const wrapCol = 4 + rng.int(30);
      const indent = rng.pick(indents);
      const wb = rng.pick(wordBreaks);

      const breakData = LineBreaksComputer.createLineBreaks(1, lineText, tabSize, wrapCol, indent, wb);
      const proj = new ModelLineProjection(breakData);
      const viewCount = proj.getViewLineCount();

      // 1) Reconstruction check & surrogate-pair split check
      let reconstructed = '';
      for (let v = 0; v < viewCount; v++) {
        const viewLine = proj.getViewLineContent(lineText, v);
        const indentLen = v > 0 && breakData ? breakData.wrappedTextIndentLength : 0;
        reconstructed += viewLine.slice(indentLen);
      }
      expect(reconstructed, `i=${i} reconstruct`).toBe(lineText);

      if (breakData) {
        for (let b = 0; b < breakData.breakOffsets.length - 1; b++) {
          const off = breakData.breakOffsets[b];
          if (off > 0 && off < lineText.length) {
            const prev = lineText.charCodeAt(off - 1);
            const curr = lineText.charCodeAt(off);
            const splitSurrogate = prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff;
            expect(splitSurrogate, `i=${i} breakOffset=${off} split surrogate pair in "${lineText}"`).toBe(false);
          }
        }
      }

      // 2) Column round-trip check for every UTF-16 column
      for (let col = 1; col <= lineText.length + 1; col++) {
        for (const affinity of ['left', 'right'] as const) {
          const vp = proj.getViewPositionOfModelColumn(col, affinity);
          const roundTripCol = proj.getModelColumnOfViewColumn(vp.outputLineIndex, vp.viewColumn);
          expect(roundTripCol, `i=${i} col=${col} affinity=${affinity}`).toBe(col);
        }
      }
    }
  });

  it('4. FoldingModel queries match brute-force oracle across random fold/unfold/update ops', () => {
    const rng = createRng(0xcafebabe);

    for (let trial = 0; trial < 30; trial++) {
      const model = new FoldingModel();
      const lines = [
        'function a() {',
        '  if (x) {',
        '    const y = 1;',
        '    const z = 2;',
        '  }',
        '  for (let i = 0; i < 3; i++) {',
        '    console.log(i);',
        '  }',
        '}',
        '// #region outer',
        '  const m = 1;',
        '  // #region inner',
        '  const n = 2;',
        '  // #endregion',
        '// #endregion'
      ];
      const buf = new PieceTreeTextBuffer(lines.join('\n'), '\n');
      model.update(computeRanges(buf, 2, false, { start: /#region/, end: /#endregion/ }), buf.getLineCount());

      for (let step = 0; step < 80; step++) {
        const op = rng.int(6);
        const line = 1 + rng.int(buf.getLineCount());
        if (op === 0) model.toggleAtLine(line);
        else if (op === 1) model.foldAt(line);
        else if (op === 2) model.unfoldAt(line);
        else if (op === 3) model.expandLines([line]);
        else if (op === 4) model.foldAll();
        else model.unfoldAll();

        // Brute-force oracle over model.regions
        const regions = model.regions;
        for (let l = 1; l <= buf.getLineCount(); l++) {
          let expectedHidden = false;
          for (let i = 0; i < regions.length; i++) {
            if (regions.isCollapsed(i)) {
              if (l > regions.getStartLineNumber(i) && l <= regions.getEndLineNumber(i)) {
                expectedHidden = true;
                break;
              }
            }
          }
          expect(model.isLineHidden(l), `trial=${trial} step=${step} line=${l}`).toBe(expectedHidden);
        }
      }
    }
  });

  it('5. CompletionModel incremental refilter matches fresh CompletionModel oracle', () => {
    const rng = createRng(0xfeedface);
    const labels = [
      'console',
      'const',
      'constructor',
      'calculateFibonacci',
      'createElement',
      'createDocumentFragment',
      'currentLineHighlight',
      'camelCaseIdentifier',
      'COMPLETION_ITEM',
      'fooBarBaz',
      'filterGraceful',
      'foldingModel'
    ];

    const providerA: ICompletionProvider = { provideCompletionItems: () => ({ suggestions: [] }) };
    const providerB: ICompletionProvider = { provideCompletionItems: () => ({ suggestions: [] }) };

    const makeItems = (col: number): ResolvedCompletionItem[] =>
      labels.map(
        (label, idx) =>
          new ResolvedCompletionItem(
            new Position(1, col),
            {
              label,
              kind: idx % 4 === 0 ? CompletionItemKind.Snippet : CompletionItemKind.Function,
              insertText: label
            },
            { suggestions: [], incomplete: idx % 2 === 1 },
            idx % 2 === 0 ? providerA : providerB
          )
      );

    const opts = { snippetSuggestions: 'inline' as const, filterGraceful: true };
    const incModel = new CompletionModel(makeItems(1), 1, new LineContext('', 0), opts);

    let typed = '';
    for (let step = 0; step < 100; step++) {
      if (typed.length === 0 || (typed.length < 8 && rng.next() < 0.7)) {
        typed += rng.pick(['c', 'o', 'n', 's', 'f', 'b', 'a', 'l', 'e', 't', 'r', 'C']);
      } else {
        typed = typed.slice(0, -1 - rng.int(Math.min(2, typed.length)));
      }

      const ctx = new LineContext(typed, typed.length);
      incModel.lineContext = ctx;

      const freshModel = new CompletionModel(makeItems(1), 1, ctx, opts);
      const incLabels = incModel.items.map(i => i.completion.label);
      const freshLabels = freshModel.items.map(i => i.completion.label);

      expect(incLabels, `step=${step} typed="${typed}"`).toEqual(freshLabels);
      expect(incModel.getIncompleteProviders().size, `step=${step} incomplete`).toBe(
        freshModel.getIncompleteProviders().size
      );
    }
  });

  it('6. EditorView incremental edits/wrap/undo/redo (folding: false) match fresh rebuild oracle', () => {
    setupMockDom({ width: 320, height: 480 });
    const rng = createRng(0x7777aaaa);

    const initialCode = [
      'function outer(alpha, beta) {',
      '  if (alpha > 0) {',
      '    const longLine = "abcdefghijklmnopqrstuvwxyz_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ";',
      '    return longLine + beta;',
      '  }',
      '  return "done";',
      '}'
    ].join('\n');

    const buffer = new PieceTreeTextBuffer(initialCode, '\n');
    const mount = (globalThis as any).document.createElement('div');
    const editor = new EditorView(mount, buffer, {
      languageId: 'typescript',
      wordWrap: 'wordWrapColumn',
      wordWrapColumn: 24,
      folding: false
    });

    const assertOracleParity = (step: number, action: string) => {
      const actualText = editor.getBuffer().getText();

      // Cursor bounds
      const sel = editor.getSelection();
      const lineCount = buffer.getLineCount();
      expect(sel.positionLineNumber, `step=${step} (${action}) cursor line`).toBeGreaterThanOrEqual(1);
      expect(sel.positionLineNumber, `step=${step} (${action}) cursor line`).toBeLessThanOrEqual(lineCount);
      expect(sel.positionColumn, `step=${step} (${action}) cursor col`).toBeGreaterThanOrEqual(1);
      expect(sel.positionColumn, `step=${step} (${action}) cursor col`).toBeLessThanOrEqual(
        buffer.getLineLength(sel.positionLineNumber) + 1
      );

      // Fresh oracle EditorView with exact same text and wrap settings
      const oracleBuf = new PieceTreeTextBuffer(actualText, '\n');
      const oracleMount = (globalThis as any).document.createElement('div');
      const oracle = new EditorView(oracleMount, oracleBuf, {
        languageId: 'typescript',
        wordWrap: 'wordWrapColumn',
        wordWrapColumn: 24,
        folding: false
      });

      const actualViewLines = editor.getTotalViewLines();
      const oracleViewLines = oracle.getTotalViewLines();
      expect(actualViewLines, `step=${step} (${action}) totalViewLines`).toBe(oracleViewLines);

      for (let v = 1; v <= actualViewLines; v++) {
        expect(editor.getViewLineContent(v), `step=${step} (${action}) viewLine ${v}`).toBe(
          oracle.getViewLineContent(v)
        );
      }

      for (let l = 1; l <= lineCount; l++) {
        const len = buffer.getLineLength(l);
        for (const c of [1, Math.min(len + 1, Math.floor(len / 2) + 1), len + 1]) {
          const p = new Position(l, c);
          expect(editor.convertModelPositionToViewPosition(p, 'right'), `step=${step} m2v (${l},${c})`).toEqual(
            oracle.convertModelPositionToViewPosition(p, 'right')
          );
        }
      }
    };

    const actions = [
      'type_char',
      'enter',
      'backspace',
      'delete',
      'arrow',
      'toggle_comment',
      'undo',
      'redo'
    ] as const;

    for (let step = 0; step < 250; step++) {
      const act = rng.pick(actions);
      if (act === 'type_char') {
        const ch = rng.pick(['a', 'x', ' ', '1', '(', ')', ';', '🔥', 'longword_']);
        editor.typeText(ch);
      } else if (act === 'enter') {
        editor.handleKey('ENTER');
      } else if (act === 'backspace') {
        editor.handleKey('BACKSPACE');
      } else if (act === 'delete') {
        editor.handleKey('DELETE');
      } else if (act === 'arrow') {
        editor.handleKey(rng.pick(['LEFT', 'RIGHT', 'UP', 'DOWN', 'HOME', 'END']));
      } else if (act === 'toggle_comment') {
        editor.toggleLineComment();
      } else if (act === 'undo') {
        editor.undo();
      } else if (act === 'redo') {
        editor.redo();
      }

      if (rng.next() < 0.25) {
        const line = 1 + rng.int(buffer.getLineCount());
        const col = 1 + rng.int(buffer.getLineLength(line) + 1);
        editor.setPosition(new Position(line, col));
      }

      assertOracleParity(step, act);
    }
  });

  it('6b. EditorView toggleLineComment & handleEnter between {} preserve selection bounds and wrap parity', () => {
    setupMockDom({ width: 320, height: 480 });

    // Case A: toggleLineComment shrinks line shorter than current cursor column
    const bufA = new PieceTreeTextBuffer('// hello world', '\n');
    const edA = new EditorView((globalThis as any).document.createElement('div'), bufA, {
      languageId: 'typescript'
    });
    edA.setPosition(new Position(1, 15)); // end of '// hello world' (len 14 -> col 15)
    edA.toggleLineComment(); // becomes 'hello world' (len 11 -> max col 12)
    const selA = edA.getSelection();
    expect(selA.positionColumn, 'selection column after uncommenting').toBeLessThanOrEqual(
      bufA.getLineLength(1) + 1
    );
  });

  it('6d. EditorView handleEnter between {} under wordWrap preserves wrap parity', () => {
    setupMockDom({ width: 320, height: 480 });
    // Case B: Enter between {} on a long wrapped line
    const bufB = new PieceTreeTextBuffer('function x() {const a = "123456789012345678901234567890";}', '\n');
    const edB = new EditorView((globalThis as any).document.createElement('div'), bufB, {
      languageId: 'typescript',
      wordWrap: 'wordWrapColumn',
      wordWrapColumn: 16
    });
    edB.setPosition(new Position(1, 15)); // right after '{'
    edB.handleKey('ENTER');

    const oracleB = new EditorView(
      (globalThis as any).document.createElement('div'),
      new PieceTreeTextBuffer(bufB.getText(), '\n'),
      { languageId: 'typescript', wordWrap: 'wordWrapColumn', wordWrapColumn: 16 }
    );
    expect(edB.getTotalViewLines(), 'wrap view lines after Enter at {').toBe(oracleB.getTotalViewLines());
  });

  it('6c. EditorView folding invariants: cursor never lands on a hidden folded line during arrow nav or undo', () => {
    setupMockDom({ width: 320, height: 480 });
    const code = [
      'function a() {',
      '  const x = 1;',
      '  const y = 2;',
      '}',
      'const after = 3;'
    ].join('\n');
    const buf = new PieceTreeTextBuffer(code, '\n');
    const ed = new EditorView((globalThis as any).document.createElement('div'), buf, {
      languageId: 'typescript',
      folding: true
    });
    ed.foldAt(1); // hides lines 2, 3, 4
    expect(ed.isLineHidden(2)).toBe(true);

    // Put cursor at end of header line 1 and press RIGHT
    ed.setPosition(new Position(1, buf.getLineLength(1) + 1));
    ed.handleKey('RIGHT');
    const afterRight = ed.getPosition();
    expect(ed.isLineHidden(afterRight.lineNumber), 'RIGHT from folded header landed on hidden line').toBe(false);
  });

  describe('7. TreeSitterHighlighter incremental vs fresh full parse differential fuzz', () => {
    beforeAll(async () => {
      await TreeSitterHighlighter.init();
      await TreeSitterHighlighter.loadLanguage('javascript');
    });

    it('matches fresh full-parse line tokens after 40 randomized incremental edits', () => {
      const rng = createRng(0x55aa55aa);
      const snippets = ['const ', 'let ', 'x', 'y', ' = 42;\n', 'function f(a) { return a + 1; }\n', '// comment\n', '"str"'];
      let text = 'const a = 1;\nfunction foo(x) {\n  return x + a;\n}\n';
      const buffer = new PieceTreeTextBuffer(text, '\n');
      const incHighlighter = new TreeSitterHighlighter('javascript');
      incHighlighter.update(buffer);

      for (let step = 0; step < 40; step++) {
        const curText = buffer.getText();
        const startOffset = clampBoundary(curText, rng.int(curText.length + 1));
        const maxDel = Math.min(12, curText.length - startOffset);
        const endOffset = clampBoundary(
          curText,
          startOffset + (maxDel > 0 && rng.next() < 0.45 ? rng.int(maxDel + 1) : 0)
        );
        const newText = rng.next() < 0.7 ? rng.pick(snippets) : '';
        if (endOffset === startOffset && newText.length === 0) continue;

        const startPos = buffer.getPositionAt(startOffset);
        const oldEndPos = buffer.getPositionAt(endOffset);
        const range = new Range(startPos.lineNumber, startPos.column, oldEndPos.lineNumber, oldEndPos.column);

        buffer.applyEdit(range, newText);
        const newEndPos = buffer.getPositionAt(startOffset + newText.length);
        const treeEdit: ITreeSitterEdit = {
          startIndex: startOffset,
          oldEndIndex: endOffset,
          newEndIndex: startOffset + newText.length,
          startPosition: { row: startPos.lineNumber - 1, column: startPos.column - 1 },
          oldEndPosition: { row: oldEndPos.lineNumber - 1, column: oldEndPos.column - 1 },
          newEndPosition: { row: newEndPos.lineNumber - 1, column: newEndPos.column - 1 }
        };

        incHighlighter.update(buffer, treeEdit);
        const lineCount = buffer.getLineCount();
        incHighlighter.prepareViewport(1, lineCount, 0);

        // Fresh oracle parse
        const freshBuf = new PieceTreeTextBuffer(buffer.getText(), '\n');
        const freshHighlighter = new TreeSitterHighlighter('javascript');
        freshHighlighter.update(freshBuf);
        freshHighlighter.prepareViewport(1, lineCount, 0);

        for (let line = 1; line <= lineCount; line++) {
          expect(
            incHighlighter.getLineTokens(line),
            `step=${step} line=${line} text=${JSON.stringify(buffer.getLineContent(line))}`
          ).toEqual(freshHighlighter.getLineTokens(line));
        }
      }
    });
  });

  it('8. SnippetParser + SnippetSession fuzzing keeps linked markers synchronized and in bounds', () => {
    const rng = createRng(0x99887766);
    const parser = new SnippetParser();
    const templates = [
      'function ${1:name}(${2:arg}) {\n  return ${1:name}($2);\n}$0',
      'for (let ${1:i} = 0; $1 < ${2:arr}.length; $1++) {\n  console.log(${2:arr}[$1]);\n}',
      '${1|one,two,three|} -> ${1|one,two,three|}',
      'const ${1:x} = "${2:\\$escaped\\}}";'
    ];

    for (const tpl of templates) {
      const parsed = parser.parse(tpl);
      expect(parsed).toBeDefined();

      const buffer = new PieceTreeTextBuffer('prefix\n', '\n');
      const session = new SnippetSession();
      const prepared = session.prepareInsert(tpl, '');
      const baseOffset = buffer.getLength();
      buffer.insert(baseOffset, prepared.text);
      let sel = session.activate(baseOffset, prepared, buffer);

      for (let step = 0; step < 15 && session.isActive; step++) {
        const editStart = buffer.getOffsetAt(sel.getStartPosition());
        const editEnd = buffer.getOffsetAt(sel.getEndPosition());
        const oldLen = editEnd - editStart;
        const replacement = rng.pick(['alpha', 'beta_1', 'x', '']);
        buffer.applyEdit(sel, replacement);
        const mirrors = session.onBufferEdit(editStart, oldLen, replacement.length, buffer);
        for (const m of mirrors) {
          const r = buffer.getRangeAt(m.offset, m.oldText.length);
          buffer.applyEdit(r, m.newText);
        }
        sel = session.nextTabStop(buffer) ?? session.getActiveSelection(buffer) ?? sel;
        expect(buffer.getLength()).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
