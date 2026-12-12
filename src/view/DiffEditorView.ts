import { PieceTreeTextBuffer } from '../core/buffer/PieceTreeTextBuffer';
import {
  IDiffChange,
  IDiffResult,
  IInlineDiffLine,
  buildInlineUnifiedDiff,
  computeDiff,
  computeLineDiff
} from '../core/diff/MyersDiff';
import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { EditorView, IEditorOptions, LineNumbersMode, WordWrapMode } from './EditorView';
import { IDecorationItem } from './ViewDecorations';
import { ILineTokensProvider } from './RenderedLinesCollection';

export interface IDiffEditorOptions {
  originalText?: string;
  modifiedText?: string;
  languageId?: string;
  renderSideBySide?: boolean;
  useInlineViewWhenSpaceIsLimited?: boolean;
  inlineThresholdWidth?: number;
  wordWrap?: WordWrapMode;
  fontSize?: number;
  fontFamily?: string;
  lineNumbers?: LineNumbersMode;
  originalTokensProvider?: ILineTokensProvider;
  modifiedTokensProvider?: ILineTokensProvider;
  onDidUpdateDiff?: (result: IDiffResult) => void;
}

const DIFF_OWNER = 'mythic-diff';
const REMOVED_LINE_COLOR = 'rgba(248, 81, 73, 0.20)';
const REMOVED_CHAR_COLOR = 'rgba(248, 81, 73, 0.44)';
const ADDED_LINE_COLOR = 'rgba(46, 160, 67, 0.20)';
const ADDED_CHAR_COLOR = 'rgba(46, 160, 67, 0.44)';

function splitLines(text: string): string[] {
  if (text.length === 0) return [''];
  return text.replace(/\r\n|\r/g, '\n').split('\n');
}

/**
 * Mythic Editor - Side-by-Side & Mobile Inline Diff Editor
 *
 * Manages synchronized original & modified [EditorView] panes on wide screens
 * and automatically switches to a unified inline diff view on narrow mobile
 * viewports (configurable via `renderSideBySide` / `useInlineViewWhenSpaceIsLimited`).
 */
export class DiffEditorView {
  readonly rootElement: HTMLElement;
  private readonly originalPane: HTMLElement;
  private readonly modifiedPane: HTMLElement;
  private readonly inlinePane: HTMLElement;

  readonly originalEditor: EditorView;
  readonly modifiedEditor: EditorView;
  private inlineEditor: EditorView | null = null;

  private options: IDiffEditorOptions;
  private sideBySide: boolean;
  private currentDiff: IDiffResult = { changes: [], addedLines: 0, removedLines: 0, hunks: 0 };
  private currentInlineLines: IInlineDiffLine[] = [];
  private activeHunkIndex: number = -1;
  private isSyncingScroll: boolean = false;
  private rediffTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed: boolean = false;

  constructor(private readonly mountElement: HTMLElement, options: IDiffEditorOptions = {}) {
    this.options = options;
    this.sideBySide = this.resolveRenderSideBySide();

    this.rootElement = document.createElement('div');
    this.rootElement.className = `mythic-diff-editor ${this.sideBySide ? 'side-by-side' : 'inline'}`;

    this.originalPane = document.createElement('div');
    this.originalPane.className = 'mythic-diff-pane mythic-diff-original';

    this.modifiedPane = document.createElement('div');
    this.modifiedPane.className = 'mythic-diff-pane mythic-diff-modified';

    this.inlinePane = document.createElement('div');
    this.inlinePane.className = 'mythic-diff-pane mythic-diff-inline';

    this.rootElement.appendChild(this.originalPane);
    this.rootElement.appendChild(this.modifiedPane);
    this.rootElement.appendChild(this.inlinePane);
    this.mountElement.appendChild(this.rootElement);

    const origBuffer = new PieceTreeTextBuffer(options.originalText ?? '', '\n');
    const modBuffer = new PieceTreeTextBuffer(options.modifiedText ?? '', '\n');

    const sharedOpts: Partial<IEditorOptions> = {
      languageId: options.languageId,
      wordWrap: options.wordWrap ?? 'off',
      fontSize: options.fontSize,
      fontFamily: options.fontFamily,
      lineNumbers: options.lineNumbers ?? 'on',
      renderLineHighlight: 'none',
      folding: false
    };

    this.originalEditor = new EditorView(this.originalPane, origBuffer, {
      ...sharedOpts,
      tokensProvider: options.originalTokensProvider
    });

    this.modifiedEditor = new EditorView(this.modifiedPane, modBuffer, {
      ...sharedOpts,
      tokensProvider: options.modifiedTokensProvider,
      onDidChangeContent: () => this.scheduleRediff()
    });

    // Keep original pane read-only at input level
    const origTextarea = this.originalPane.querySelector?.('textarea') as HTMLTextAreaElement | null;
    if (origTextarea) origTextarea.readOnly = true;

    this.bindScrollSync();
    this.updatePaneVisibility();
    this.recomputeDiff();
  }

  private resolveRenderSideBySide(): boolean {
    if (this.options.renderSideBySide === false) return false;
    const useInline = this.options.useInlineViewWhenSpaceIsLimited ?? true;
    if (useInline) {
      const threshold = this.options.inlineThresholdWidth ?? 640;
      const width = this.mountElement.clientWidth || this.mountElement.getBoundingClientRect().width || 800;
      if (width > 0 && width < threshold) {
        return false;
      }
    }
    return this.options.renderSideBySide ?? true;
  }

  private bindScrollSync(): void {
    const syncScroll = (source: EditorView, target: EditorView) => {
      source.scrollContainer.addEventListener('scroll', () => {
        if (this.isSyncingScroll || !this.sideBySide) return;
        this.isSyncingScroll = true;
        try {
          target.scrollContainer.scrollTop = source.scrollContainer.scrollTop;
          target.scrollContainer.scrollLeft = source.scrollContainer.scrollLeft;
        } finally {
          this.isSyncingScroll = false;
        }
      });
    };

    syncScroll(this.originalEditor, this.modifiedEditor);
    syncScroll(this.modifiedEditor, this.originalEditor);
  }

  private updatePaneVisibility(): void {
    this.rootElement.className = `mythic-diff-editor ${this.sideBySide ? 'side-by-side' : 'inline'}`;
    this.originalPane.style.display = this.sideBySide ? 'flex' : 'none';
    this.modifiedPane.style.display = this.sideBySide ? 'flex' : 'none';
    this.inlinePane.style.display = this.sideBySide ? 'none' : 'flex';
  }

  private scheduleRediff(): void {
    if (this.disposed) return;
    if (this.rediffTimer !== null) clearTimeout(this.rediffTimer);
    this.rediffTimer = setTimeout(() => {
      this.rediffTimer = null;
      if (!this.disposed) this.recomputeDiff();
    }, 100);
  }

  recomputeDiff(): IDiffResult {
    const origText = this.originalEditor.getBuffer().getText();
    const modText = this.modifiedEditor.getBuffer().getText();
    this.currentDiff = computeDiff(origText, modText, { computeCharChanges: true });
    if (this.activeHunkIndex >= this.currentDiff.changes.length) {
      this.activeHunkIndex = this.currentDiff.changes.length - 1;
    }

    if (this.sideBySide) {
      this.applySideBySideDecorations();
    } else {
      this.renderInlineView(origText, modText);
    }

    this.options.onDidUpdateDiff?.(this.currentDiff);
    return this.currentDiff;
  }

  private applySideBySideDecorations(): void {
    const origDecos: IDecorationItem[] = [];
    const modDecos: IDecorationItem[] = [];

    for (const hunk of this.currentDiff.changes) {
      if (hunk.originalEndLineNumber >= hunk.originalStartLineNumber) {
        for (let ln = hunk.originalStartLineNumber; ln <= hunk.originalEndLineNumber; ln++) {
          origDecos.push({
            line: ln,
            kind: 'line',
            wholeLine: true,
            color: REMOVED_LINE_COLOR
          });
        }
      }

      if (hunk.modifiedEndLineNumber >= hunk.modifiedStartLineNumber) {
        for (let ln = hunk.modifiedStartLineNumber; ln <= hunk.modifiedEndLineNumber; ln++) {
          modDecos.push({
            line: ln,
            kind: 'line',
            wholeLine: true,
            color: ADDED_LINE_COLOR
          });
        }
      }

      if (hunk.charChanges) {
        for (const ch of hunk.charChanges) {
          if (ch.originalEndColumn > ch.originalStartColumn) {
            origDecos.push({
              startLineNumber: ch.originalLineNumber,
              startColumn: ch.originalStartColumn,
              endColumn: ch.originalEndColumn,
              kind: 'line',
              wholeLine: false,
              color: REMOVED_CHAR_COLOR
            });
          }
          if (ch.modifiedEndColumn > ch.modifiedStartColumn) {
            modDecos.push({
              startLineNumber: ch.modifiedLineNumber,
              startColumn: ch.modifiedStartColumn,
              endColumn: ch.modifiedEndColumn,
              kind: 'line',
              wholeLine: false,
              color: ADDED_CHAR_COLOR
            });
          }
        }
      }
    }

    this.originalEditor.setDecorations(DIFF_OWNER, 'lines', origDecos);
    this.modifiedEditor.setDecorations(DIFF_OWNER, 'lines', modDecos);
  }

  private renderInlineView(origText: string, modText: string): void {
    const origLines = splitLines(origText);
    const modLines = splitLines(modText);
    this.currentInlineLines = buildInlineUnifiedDiff(origLines, modLines, this.currentDiff.changes);
    const unifiedText = this.currentInlineLines.map(l => l.text).join('\n');
    const unifiedBuffer = new PieceTreeTextBuffer(unifiedText, '\n');

    const lineNumberFormatter = (lineNum: number): string => {
      const meta = this.currentInlineLines[lineNum - 1];
      if (!meta) return String(lineNum);
      if (meta.type === 'added') return `+${meta.modifiedLineNumber ?? ''}`;
      if (meta.type === 'removed') return `-${meta.originalLineNumber ?? ''}`;
      return String(meta.modifiedLineNumber ?? lineNum);
    };

    if (!this.inlineEditor) {
      this.inlineEditor = new EditorView(this.inlinePane, unifiedBuffer, {
        languageId: this.options.languageId,
        wordWrap: this.options.wordWrap ?? 'off',
        fontSize: this.options.fontSize,
        fontFamily: this.options.fontFamily,
        lineNumbers: lineNumberFormatter,
        renderLineHighlight: 'none',
        folding: false,
        tokensProvider: this.options.modifiedTokensProvider
      });
    } else {
      this.inlineEditor.setBuffer(unifiedBuffer);
    }

    const inlineDecos: IDecorationItem[] = [];
    for (let i = 0; i < this.currentInlineLines.length; i++) {
      const entry = this.currentInlineLines[i];
      if (entry.type === 'added') {
        inlineDecos.push({ line: i + 1, kind: 'line', wholeLine: true, color: ADDED_LINE_COLOR });
      } else if (entry.type === 'removed') {
        inlineDecos.push({ line: i + 1, kind: 'line', wholeLine: true, color: REMOVED_LINE_COLOR });
      }
    }
    this.inlineEditor.setDecorations(DIFF_OWNER, 'inline', inlineDecos);
  }

  setModels(originalText: string, modifiedText: string): void {
    this.originalEditor.setBuffer(new PieceTreeTextBuffer(originalText, '\n'));
    this.modifiedEditor.setBuffer(new PieceTreeTextBuffer(modifiedText, '\n'));
    this.activeHunkIndex = -1;
    this.recomputeDiff();
  }

  getOriginalText(): string {
    return this.originalEditor.getBuffer().getText();
  }

  getModifiedText(): string {
    return this.modifiedEditor.getBuffer().getText();
  }

  getDiffResult(): IDiffResult {
    return this.currentDiff;
  }

  getChanges(): IDiffChange[] {
    return this.currentDiff.changes;
  }

  isSideBySide(): boolean {
    return this.sideBySide;
  }

  setRenderSideBySide(sideBySide: boolean): void {
    this.options.renderSideBySide = sideBySide;
    if (this.sideBySide === sideBySide) return;
    this.sideBySide = sideBySide;
    this.updatePaneVisibility();
    this.recomputeDiff();
    this.layout();
  }

  setLanguage(languageId: string): void {
    this.options.languageId = languageId;
    this.originalEditor.setLanguage(languageId);
    this.modifiedEditor.setLanguage(languageId);
    this.inlineEditor?.setLanguage(languageId);
  }

  nextChange(): IDiffChange | null {
    if (this.currentDiff.changes.length === 0) return null;
    this.activeHunkIndex = (this.activeHunkIndex + 1) % this.currentDiff.changes.length;
    const hunk = this.currentDiff.changes[this.activeHunkIndex];
    this.revealHunk(hunk, this.activeHunkIndex);
    return hunk;
  }

  prevChange(): IDiffChange | null {
    if (this.currentDiff.changes.length === 0) return null;
    this.activeHunkIndex =
      this.activeHunkIndex <= 0 ? this.currentDiff.changes.length - 1 : this.activeHunkIndex - 1;
    const hunk = this.currentDiff.changes[this.activeHunkIndex];
    this.revealHunk(hunk, this.activeHunkIndex);
    return hunk;
  }

  private revealHunk(hunk: IDiffChange, hunkIndex: number): void {
    if (this.sideBySide) {
      const origLine = Math.max(1, hunk.originalStartLineNumber);
      const modLine = Math.max(1, hunk.modifiedStartLineNumber);
      this.originalEditor.revealLine(origLine, 1, true);
      this.modifiedEditor.revealLine(modLine, 1, true);
    } else if (this.inlineEditor) {
      const inlineIdx = this.currentInlineLines.findIndex(l => l.hunkIndex === hunkIndex);
      if (inlineIdx !== -1) {
        this.inlineEditor.revealLine(inlineIdx + 1, 1, true);
      }
    }
  }

  /**
   * Reverts a single diff hunk in the modified buffer back to the original content.
   */
  revertChange(hunkIndex: number): boolean {
    const hunk = this.currentDiff.changes[hunkIndex];
    if (!hunk) return false;

    const origBuf: ITextBuffer = this.originalEditor.getBuffer();
    const modBuf: ITextBuffer = this.modifiedEditor.getBuffer();

    const origLines: string[] = [];
    if (hunk.originalEndLineNumber >= hunk.originalStartLineNumber) {
      for (let ln = hunk.originalStartLineNumber; ln <= hunk.originalEndLineNumber; ln++) {
        origLines.push(origBuf.getLineContent(ln));
      }
    }
    const replacementBlock = origLines.join('\n');

    if (hunk.kind === 'insert') {
      const startLine = hunk.modifiedStartLineNumber;
      const endLine = hunk.modifiedEndLineNumber;
      if (startLine > 1) {
        const prevLen = modBuf.getLineLength(startLine - 1);
        const endLen = modBuf.getLineLength(endLine);
        this.modifiedEditor.applyEdits([
          {
            range: {
              startLineNumber: startLine - 1,
              startColumn: prevLen + 1,
              endLineNumber: endLine,
              endColumn: endLen + 1
            },
            text: ''
          }
        ]);
      } else if (endLine < modBuf.getLineCount()) {
        this.modifiedEditor.applyEdits([
          {
            range: {
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: endLine + 1,
              endColumn: 1
            },
            text: ''
          }
        ]);
      } else {
        this.modifiedEditor.applyEdits([
          {
            range: {
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: endLine,
              endColumn: modBuf.getLineLength(endLine) + 1
            },
            text: ''
          }
        ]);
      }
    } else if (hunk.kind === 'delete') {
      const anchorLine = Math.max(0, hunk.modifiedStartLineNumber);
      if (anchorLine === 0) {
        this.modifiedEditor.applyEdits([
          {
            range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
            text: replacementBlock + (modBuf.getLength() > 0 ? '\n' : '')
          }
        ]);
      } else {
        const col = modBuf.getLineLength(anchorLine) + 1;
        this.modifiedEditor.applyEdits([
          {
            range: {
              startLineNumber: anchorLine,
              startColumn: col,
              endLineNumber: anchorLine,
              endColumn: col
            },
            text: '\n' + replacementBlock
          }
        ]);
      }
    } else {
      // 'modify'
      const endLen = modBuf.getLineLength(hunk.modifiedEndLineNumber);
      this.modifiedEditor.applyEdits([
        {
          range: {
            startLineNumber: hunk.modifiedStartLineNumber,
            startColumn: 1,
            endLineNumber: hunk.modifiedEndLineNumber,
            endColumn: endLen + 1
          },
          text: replacementBlock
        }
      ]);
    }

    if (this.rediffTimer !== null) {
      clearTimeout(this.rediffTimer);
      this.rediffTimer = null;
    }
    this.recomputeDiff();
    return true;
  }

  layout(): void {
    const nextSideBySide = this.resolveRenderSideBySide();
    if (nextSideBySide !== this.sideBySide && this.options.renderSideBySide !== false) {
      this.sideBySide = nextSideBySide;
      this.updatePaneVisibility();
      this.recomputeDiff();
    }
    if (this.sideBySide) {
      this.originalEditor.layout();
      this.modifiedEditor.layout();
    } else {
      this.inlineEditor?.layout();
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.rediffTimer !== null) {
      clearTimeout(this.rediffTimer);
      this.rediffTimer = null;
    }
    this.originalEditor.disposeDecorations(DIFF_OWNER);
    this.modifiedEditor.disposeDecorations(DIFF_OWNER);
    this.inlineEditor?.disposeDecorations(DIFF_OWNER);
    this.originalEditor.dispose();
    this.modifiedEditor.dispose();
    this.inlineEditor?.dispose();
    if (this.rootElement.parentNode === this.mountElement) {
      this.mountElement.removeChild(this.rootElement);
    }
  }
}

export { computeLineDiff };
