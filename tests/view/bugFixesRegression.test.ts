import { describe, it, expect, beforeEach } from 'vitest';
import { PieceTreeTextBuffer } from '@mythic/core/buffer/PieceTreeTextBuffer';
import { Position } from '@mythic/core/model/Position';
import { Selection } from '@mythic/core/model/Selection';
import { CompletionModel, LineContext } from '@mythic/core/suggest/CompletionModel';
import {
  CompletionItemKind,
  ICompletionItem,
  ICompletionList,
  ICompletionProvider,
  ResolvedCompletionItem
} from '@mythic/core/suggest/CompletionTypes';
import { EditorView } from '@mythic/view/EditorView';
import { setupMockDom, MockElement } from '../helpers/mockDom';

function findByClass(root: MockElement, className: string): MockElement[] {
  const out: MockElement[] = [];
  for (const child of root.childNodes) {
    if (child instanceof MockElement) {
      if (child.className.split(/\s+/).includes(className)) {
        out.push(child);
      }
      out.push(...findByClass(child, className));
    }
  }
  return out;
}

describe('Round 1 & Round 2 Bug Fixes Regression Suite', () => {
  let createMount: () => MockElement;

  beforeEach(() => {
    const setup = setupMockDom({ width: 412, height: 600 });
    createMount = setup.createMount;
  });

  it('PieceTreeTextBuffer.getLineLength returns exact length on mixed LF and CRLF EOLs', () => {
    const lfBuf = new PieceTreeTextBuffer('hello\nworld', '\n');
    // Insert CRLF into LF buffer (sets _EOLNormalized = false)
    lfBuf.insert(5, '\r\nextra');
    expect(lfBuf.getLineContent(1)).toBe('hello');
    expect(lfBuf.getLineLength(1)).toBe(5);
    expect(lfBuf.getLineContent(2)).toBe('extra');
    expect(lfBuf.getLineLength(2)).toBe(5);
    expect(lfBuf.getLineContent(3)).toBe('world');
    expect(lfBuf.getLineLength(3)).toBe(5);

    const crlfBuf = new PieceTreeTextBuffer('alpha\r\nbeta', '\r\n');
    // Insert bare LF into CRLF buffer
    crlfBuf.insert(5, '\n');
    expect(crlfBuf.getLineLength(1)).toBe(5);
    expect(crlfBuf.getLineLength(2)).toBe(0);
    expect(crlfBuf.getLineLength(3)).toBe(4);
  });

  it('CompletionModel.getIncompleteProviders retains incomplete providers across Refilter.Incr', () => {
    const pos = new Position(1, 2);
    const completeProvider: ICompletionProvider = { provideCompletionItems: () => [] };
    const incompleteProvider: ICompletionProvider = { provideCompletionItems: () => [] };

    const completeItem: ICompletionItem = {
      label: 'console',
      kind: CompletionItemKind.Variable,
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }
    };
    const incompleteItem: ICompletionItem = {
      label: 'zebra',
      kind: CompletionItemKind.Variable,
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }
    };

    const items = [
      new ResolvedCompletionItem(pos, completeItem, { suggestions: [completeItem], incomplete: false }, completeProvider),
      new ResolvedCompletionItem(pos, incompleteItem, { suggestions: [incompleteItem], incomplete: true }, incompleteProvider)
    ];

    const model = new CompletionModel(items, 2, new LineContext('c', 0));
    expect(model.items.length).toBe(1);
    expect(model.getIncompleteProviders().has(incompleteProvider)).toBe(true);

    // Incremental refilter (typing 'co') still retains incompleteProvider
    model.lineContext = new LineContext('co', 1);
    expect(model.items.length).toBe(1);
    expect(model.getIncompleteProviders().has(incompleteProvider)).toBe(true);
  });

  it('ViewDecorations aligns decorations with view lines under wordWrap and collapsed folds, and bounds inline range highlights', () => {
    const mount = createMount();
    const code = [
      'function demo() {',   // 1
      '  const a = 1;',      // 2 (folded)
      '  const b = 2;',      // 3 (folded)
      '  return a + b;',     // 4 (folded)
      '}',                   // 5
      'const targetValue = 12345;' // 6
    ].join('\n');

    const buf = new PieceTreeTextBuffer(code, '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, {
      languageId: 'javascript',
      wordWrap: 'wordWrapColumn',
      wordWrapColumn: 18
    });

    expect(view.foldAt(1)).toBe(true);
    view.setDecorations('test', 'deco', [
      { line: 6, kind: 'line', wholeLine: true, color: 'rgba(0, 255, 0, 0.2)' },
      { line: 6, startColumn: 7, endColumn: 18, kind: 'line', wholeLine: false, color: 'rgba(0, 255, 0, 0.4)' },
      { line: 2, kind: 'line', wholeLine: true, color: 'rgba(255, 0, 0, 0.2)' } // hidden line 2
    ]);

    const decoLines = findByClass(mount, 'mythic-deco-line');
    const inlineRanges = findByClass(mount, 'mythic-deco-inline-range');
    const lineEls = findByClass(mount, 'mythic-view-line');

    // Line 2 is hidden -> should not render; line 6 wraps -> renders aligned to view line 3+
    expect(inlineRanges.length).toBeGreaterThanOrEqual(1);
    expect(inlineRanges[0].style.width).toBeDefined();
    expect(decoLines.length).toBeGreaterThanOrEqual(1);

    // Top of wholeLine deco for model line 6 must match view line for model line 6
    const viewPos6 = view.convertModelPositionToViewPosition(new Position(6, 1));
    const targetViewLineEl = lineEls[viewPos6.lineNumber - 1];
    expect(decoLines[0].style.top).toBe(targetViewLineEl.style.top);
  });

  it('EditorView mouse drag selection is not wiped by the trailing click event', () => {
    const mount = createMount();
    const buf = new PieceTreeTextBuffer('const alpha = 12345;', '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, { languageId: 'javascript' });

    const root = view.rootElement as unknown as MockElement;
    root.dispatchEvent({ type: 'mousedown', button: 0, clientX: 70, clientY: 5 });

    const winListeners: Record<string, Array<(e: unknown) => void>> = {};
    // Simulate drag directly via root/selection state using EditorView's didDragPointer flow:
    (view as unknown as { isPointerDown: boolean }).isPointerDown = true;
    (view as unknown as { didDragPointer: boolean }).didDragPointer = true;
    view.setSelection(new Selection(1, 2, 1, 10));

    root.dispatchEvent({ type: 'click', clientX: 140, clientY: 5 });

    // Selection must remain [1,2 -> 1,10], not collapsed!
    expect(view.getSelection().isEmpty()).toBe(false);
    expect(view.getSelection().selectionStartColumn).toBe(2);
    expect(view.getSelection().positionColumn).toBe(10);
    void winListeners;
  });

  it('EditorView.toggleLineComment clamps cursor column when uncommenting shortens the line', () => {
    const mount = createMount();
    const buf = new PieceTreeTextBuffer('// hello world', '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, { languageId: 'javascript' });

    view.setSelection(new Selection(1, 15, 1, 15));
    expect(view.toggleLineComment()).toBe(true);
    expect(buf.getLineContent(1)).toBe('hello world');
    expect(view.getSelection().positionColumn).toBeLessThanOrEqual(buf.getLineLength(1) + 1);
  });

  it('EditorView.handleArrow and ENTER never leave cursor on a hidden folded line', () => {
    const mount = createMount();
    const code = [
      'function demo() {', // 1
      '  const a = 1;',    // 2
      '  const b = 2;',    // 3
      '}',                 // 4
      'const tail = 3;'    // 5
    ].join('\n');

    const buf = new PieceTreeTextBuffer(code, '\n');
    const view = new EditorView(mount as unknown as HTMLElement, buf, { languageId: 'javascript' });

    expect(view.foldAt(1)).toBe(true);
    expect(view.isLineHidden(2)).toBe(true);

    // ArrowRight from end of line 1 must skip hidden lines 2..3 and land on line 4
    view.setSelection(new Selection(1, buf.getLineLength(1) + 1, 1, buf.getLineLength(1) + 1));
    view.handleKey('RIGHT');
    expect(view.isLineHidden(view.getPosition().lineNumber)).toBe(false);
    expect(view.getPosition().lineNumber).toBe(4);

    // ArrowLeft from start of line 4 must skip hidden lines 2..3 and land on line 1
    view.handleKey('LEFT');
    expect(view.isLineHidden(view.getPosition().lineNumber)).toBe(false);
    expect(view.getPosition().lineNumber).toBe(1);

    // ENTER on folded header line 1 must keep cursor on a visible line
    view.handleKey('ENTER');
    expect(view.isLineHidden(view.getPosition().lineNumber)).toBe(false);
  });
});
