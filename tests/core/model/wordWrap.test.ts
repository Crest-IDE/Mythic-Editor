import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  LineBreaksComputer,
  WrappingCharacterClassifier,
  WrappingIndent,
  ModelLineProjection,
  PrefixSumComputer,
  Position,
  Selection
} from '../../../src/core/model';
import { PieceTreeTextBuffer } from '../../../src/core/buffer/PieceTreeTextBuffer';
import { EditorView } from '../../../src/view/EditorView';

// --- Minimal Mock DOM for EditorView tests in Node environment ---
class MockClassList {
  private classes = new Set<string>();
  constructor(initial: string = '') {
    if (initial) {
      initial.split(/\s+/).filter(Boolean).forEach((c) => this.classes.add(c));
    }
  }
  add(...tokens: string[]) {
    tokens.forEach((t) => this.classes.add(t));
  }
  remove(...tokens: string[]) {
    tokens.forEach((t) => this.classes.delete(t));
  }
  contains(token: string) {
    return this.classes.has(token);
  }
}

class MockElement {
  style: Record<string, string> = {};
  classList = new MockClassList();
  childNodes: any[] = [];
  parentNode: any = null;
  textContent: string = '';
  value: string = '';
  selectionStart: number = 0;
  selectionEnd: number = 0;
  private attributes = new Map<string, string>();

  appendChild(child: any): any {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: any): any {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(other: any): boolean {
    if (other === this) return true;
    for (const child of this.childNodes) {
      if (child === other || (child.contains && child.contains(other))) return true;
    }
    return false;
  }

  addEventListener() {}
  removeEventListener() {}
  setAttribute(k: string, v: string) {
    this.attributes.set(k, v);
  }
  getAttribute(k: string) {
    return this.attributes.get(k) ?? null;
  }
  focus() {}
  blur() {}
  getBoundingClientRect() {
    return { top: 0, left: 0, width: 800, height: 600, bottom: 600, right: 800 };
  }
}

describe('Monaco Word Wrap Subsystem', () => {
  describe('LineBreaksComputer (Monospace Line Breaks Algorithm)', () => {
    it('returns null if text length <= 1 or fits within wrappingColumn', () => {
      const result = LineBreaksComputer.createLineBreaks(1, 'hello world', 4, 80, WrappingIndent.Same);
      expect(result).toBeNull();
    });

    it('breaks simple ASCII text at space boundary before column limit', () => {
      const text = 'The quick brown fox jumps over the lazy dog';
      // wrappingColumn = 15
      const breaks = LineBreaksComputer.createLineBreaks(1, text, 4, 15, WrappingIndent.None);
      expect(breaks).not.toBeNull();
      expect(breaks!.breakOffsets.length).toBeGreaterThan(1);

      // Verify each slice length is <= wrappingColumn
      let prevOffset = 0;
      for (const off of breaks!.breakOffsets) {
        const slice = text.slice(prevOffset, off);
        expect(slice.length).toBeLessThanOrEqual(16);
        prevOffset = off;
      }
      expect(breaks!.breakOffsets[breaks!.breakOffsets.length - 1]).toBe(text.length);
    });

    it('hard-breaks unbreakable long words when no break opportunity exists', () => {
      const longWord = 'supercalifragilisticexpialidocious';
      const breaks = LineBreaksComputer.createLineBreaks(1, longWord, 4, 10, WrappingIndent.None);
      expect(breaks).not.toBeNull();
      // Should break into chunks of <= 10 characters
      expect(breaks!.breakOffsets[0]).toBe(10);
      expect(breaks!.breakOffsets[1]).toBe(20);
      expect(breaks!.breakOffsets[2]).toBe(30);
      expect(breaks!.breakOffsets[3]).toBe(34);
    });

    it('obeys Kinsoku Shori rules for CJK punctuation and brackets', () => {
      // Rule 1: Break allowed between Han ideographs
      const cjk = '今天天气非常好，我们一起去公园散步吧！';
      const breaks = LineBreaksComputer.createLineBreaks(1, cjk, 4, 10, WrappingIndent.None);
      expect(breaks).not.toBeNull();

      // Rule 2: Cannot break directly before closing punctuation (， or ！ or 。)
      for (const breakOffset of breaks!.breakOffsets) {
        const charAtBreak = cjk.charAt(breakOffset);
        expect(charAtBreak).not.toBe('，');
        expect(charAtBreak).not.toBe('！');
        expect(charAtBreak).not.toBe('。');
      }
    });

    it('computes correct wrapped text indentation modes', () => {
      const indentedLine = '    const x = "very long string that should wrap into multiple visual lines";';
      // None: continuation indent is 0
      const bNone = LineBreaksComputer.createLineBreaks(1, indentedLine, 4, 30, WrappingIndent.None);
      expect(bNone!.wrappedTextIndentLength).toBe(0);

      // Same: continuation indent matches leading whitespace (4)
      const bSame = LineBreaksComputer.createLineBreaks(1, indentedLine, 4, 30, WrappingIndent.Same);
      expect(bSame!.wrappedTextIndentLength).toBe(4);

      // Indent: continuation indent is parent (4) + tabSize (4) = 8
      const bIndent = LineBreaksComputer.createLineBreaks(1, indentedLine, 4, 30, WrappingIndent.Indent);
      expect(bIndent!.wrappedTextIndentLength).toBe(8);

      // DeepIndent: continuation indent is parent (4) + 2*tabSize (8) = 12
      const bDeep = LineBreaksComputer.createLineBreaks(1, indentedLine, 4, 30, WrappingIndent.DeepIndent);
      expect(bDeep!.wrappedTextIndentLength).toBe(12);
    });
  });

  describe('ModelLineProjection & Coordinate Translation', () => {
    it('accurately translates model columns to visual view positions and vice versa', () => {
      const text = 'Alpha Beta Gamma Delta Epsilon Zeta Eta';
      const breaks = LineBreaksComputer.createLineBreaks(1, text, 4, 15, WrappingIndent.Same);
      expect(breaks).not.toBeNull();

      const proj = new ModelLineProjection(breaks);
      expect(proj.getViewLineCount()).toBe(breaks!.breakOffsets.length);

      // Test round-trip translation for all model character columns 1..len+1
      for (let modelCol = 1; modelCol <= text.length + 1; modelCol++) {
        const viewPos = proj.getViewPositionOfModelColumn(modelCol, 'right');
        expect(viewPos.outputLineIndex).toBeGreaterThanOrEqual(0);
        expect(viewPos.outputLineIndex).toBeLessThan(proj.getViewLineCount());

        const recoveredModelCol = proj.getModelColumnOfViewColumn(viewPos.outputLineIndex, viewPos.viewColumn);
        expect(recoveredModelCol).toBe(modelCol);
      }
    });

    it('renders view line content with continuation indent on slice > 0', () => {
      const text = '    FirstPart SecondPart ThirdPart';
      const breaks = LineBreaksComputer.createLineBreaks(1, text, 4, 16, WrappingIndent.Same);
      expect(breaks).not.toBeNull();

      const proj = new ModelLineProjection(breaks);
      const slice0 = proj.getViewLineContent(text, 0);
      const slice1 = proj.getViewLineContent(text, 1);

      // Slice 0 starts with original 4 spaces
      expect(slice0.startsWith('    FirstPart')).toBe(true);
      // Slice 1 has continuation indentation (4 spaces) prepended
      expect(slice1.startsWith('    ')).toBe(true);
    });
  });

  describe('PrefixSumComputer (Visual vs Logical Line Indexing)', () => {
    it('manages prefix sums and maps view lines to model lines in O(log N)', () => {
      // Model line 1: 3 visual lines
      // Model line 2: 1 visual line
      // Model line 3: 2 visual lines
      const counts = new Uint32Array([3, 1, 2]);
      const psc = new PrefixSumComputer(counts);

      expect(psc.getTotalSum()).toBe(6);

      // View line 1 -> modelLine 1, slice 0
      expect(psc.getLocationAtViewLine(1)).toEqual({ modelLineNumber: 1, outputLineIndex: 0, isFirstViewLine: true });
      // View line 2 -> modelLine 1, slice 1
      expect(psc.getLocationAtViewLine(2)).toEqual({ modelLineNumber: 1, outputLineIndex: 1, isFirstViewLine: false });
      // View line 3 -> modelLine 1, slice 2
      expect(psc.getLocationAtViewLine(3)).toEqual({ modelLineNumber: 1, outputLineIndex: 2, isFirstViewLine: false });
      // View line 4 -> modelLine 2, slice 0
      expect(psc.getLocationAtViewLine(4)).toEqual({ modelLineNumber: 2, outputLineIndex: 0, isFirstViewLine: true });
      // View line 5 -> modelLine 3, slice 0
      expect(psc.getLocationAtViewLine(5)).toEqual({ modelLineNumber: 3, outputLineIndex: 0, isFirstViewLine: true });
      // View line 6 -> modelLine 3, slice 1
      expect(psc.getLocationAtViewLine(6)).toEqual({ modelLineNumber: 3, outputLineIndex: 1, isFirstViewLine: false });

      // Inverse lookup: getViewLineNumber
      expect(psc.getViewLineNumber(1, 0)).toBe(1);
      expect(psc.getViewLineNumber(1, 2)).toBe(3);
      expect(psc.getViewLineNumber(2, 0)).toBe(4);
      expect(psc.getViewLineNumber(3, 1)).toBe(6);
    });
  });

  describe('EditorView Word Wrap Integration', () => {
    let originalDoc: any;
    let originalWin: any;

    beforeEach(() => {
      originalDoc = (globalThis as any).document;
      originalWin = (globalThis as any).window;
      const mockBody = new MockElement();
      (globalThis as any).document = {
        body: mockBody,
        createElement: () => new MockElement(),
        createTextNode: (t: string) => ({ textContent: t, nodeType: 3 }),
        createDocumentFragment: () => ({
          childNodes: [] as any[],
          appendChild(c: any) { this.childNodes.push(c); return c; }
        }),
        addEventListener: () => {},
        removeEventListener: () => {}
      };
      (globalThis as any).window = {
        addEventListener: () => {},
        removeEventListener: () => {}
      };
    });

    afterEach(() => {
      (globalThis as any).document = originalDoc;
      (globalThis as any).window = originalWin;
    });

    it('switches between word wrap off and on dynamically', () => {
      const buffer = new PieceTreeTextBuffer();
      buffer.insert(0, 'Short line\n' + 'A very long line that has many words to trigger wrapping in the editor\n' + 'Another short line');

      const target = new MockElement() as any;
      const editor = new EditorView(target, buffer, {
        wordWrap: 'off'
      });

      expect(editor.getWordWrap()).toBe('off');
      expect(editor.getTotalViewLines()).toBe(3);

      // Enable word wrap with fixed column 20
      editor.setWordWrap('wordWrapColumn', 20);
      expect(editor.getWordWrap()).toBe('wordWrapColumn');
      expect(editor.getTotalViewLines()).toBeGreaterThan(3);

      // View line 1 is line 1
      expect(editor.getViewLineLocation(1).modelLineNumber).toBe(1);
      // View line 2 is line 2 slice 0
      expect(editor.getViewLineLocation(2).modelLineNumber).toBe(2);
      expect(editor.getViewLineLocation(2).outputLineIndex).toBe(0);

      // Switch back to off
      editor.setWordWrap('off');
      expect(editor.getTotalViewLines()).toBe(3);
    });

    it('correctly maps cursor positions and navigates up/down on wrapped lines', () => {
      const buffer = new PieceTreeTextBuffer();
      // Single long line
      buffer.insert(0, 'First word second word third word fourth word fifth word sixth word');

      const target = new MockElement() as any;
      const editor = new EditorView(target, buffer, {
        wordWrap: 'wordWrapColumn',
        wordWrapColumn: 20
      });

      expect(editor.getTotalViewLines()).toBeGreaterThan(1);

      // Place cursor at beginning
      editor.setPosition(new Position(1, 1));
      let viewPos = editor.getViewPosition(new Position(1, 1));
      expect(viewPos.lineNumber).toBe(1);
      expect(viewPos.column).toBe(1);

      // Press Arrow Down -> moves to visual line 2
      editor.handleKey('DOWN');
      const posAfterDown = editor.getPosition();
      const viewPosAfterDown = editor.getViewPosition(posAfterDown);
      expect(viewPosAfterDown.lineNumber).toBe(2);

      // Press Arrow Up -> moves back to visual line 1
      editor.handleKey('UP');
      const posAfterUp = editor.getPosition();
      const viewPosAfterUp = editor.getViewPosition(posAfterUp);
      expect(viewPosAfterUp.lineNumber).toBe(1);
    });
  });
});
