/**
 * Mythic Editor - High-Performance View Engine
 *
 * Coordinates the virtualized viewport, line rendering, cursor, selection overlays,
 * and mobile/desktop input controllers.
 */

import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { Position } from '../core/model/Position';
import { Range } from '../core/model/Range';
import { Selection } from '../core/model/Selection';
import {
  LineBreaksComputer,
  ModelLineProjection,
  PrefixSumComputer,
  WrappingIndent,
  type WordBreakMode
} from '../core/model';
import { SearchParams, USUAL_WORD_SEPARATORS, findMatches } from '../core/find/TextModelSearch';
import { FontMetrics, IFontMetrics } from './FontMetrics';
import { getEditorSettingDefault, resolveSuggestOptions, wrappingIndentFromSetting } from './EditorSettings';
import { Viewport } from './Viewport';
import { RenderedLinesCollection, ILineToken, ILineTokensProvider, IViewLineDataProvider } from './RenderedLinesCollection';
import type { ITreeSitterEdit } from '../syntax/TreeSitterHighlighter';
import { ViewGutter } from './ViewGutter';
import { ViewCursor } from './ViewCursor';
import { ViewSelection } from './ViewSelection';
import { ViewCurrentLineHighlight, LineHighlightMode } from './ViewCurrentLineHighlight';
import { ViewBracketMatch } from './ViewBracketMatch';
import { ViewIndentGuides, IGuidesOptions } from './ViewIndentGuides';
import { ViewDecorations, IDecorationItem } from './ViewDecorations';
import { ViewScrollbar, type IScrollbarHost } from './ViewScrollbar';
import { BracketMatching, type BracketMatch, IInvalidBracket } from '../core/language/BracketMatching';
import { guessIndentation } from '../core/language/IndentationGuesser';
import { InputController } from './InputController';
import { AutoClosingPairs } from './AutoClosingPairs';
import { EditStack } from '../core/model/EditStack';
import { TextChange } from '../core/model/TextChange';
import { CursorColumns } from '../core/model/CursorColumns';
import { LanguageConfigurationRegistry } from '../core/language/LanguageConfigurationRegistry';
import { OnEnterSupport } from '../core/language/OnEnterSupport';
import { TouchSelectionController, IEditorTouchHost } from './TouchSelectionController';
import { FindController } from './FindController';
import { FoldingModel } from '../core/language/FoldingModel';
import { FoldingRegions } from '../core/language/FoldingRanges';
import { computeRanges } from '../core/language/IndentRangeProvider';
import type { FoldingMarkers } from '../core/language/languageConfiguration';
import type { IDisposable } from '../core/suggest/CancellationToken';
import type { ICompletionProvider, ISuggestOptions } from '../core/suggest/CompletionTypes';
import { SuggestController, type ITransactionalEditItem } from './SuggestController';
import { getWordBoundsAtPosition } from '../core/suggest/BuiltInProviders';
import './editor.css';

const OCCURRENCE_DECORATION_OWNER = 'mythic-occurrences';

export interface IEditorEdit {
  range: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
  text: string;
}

export type WordWrapMode = 'off' | 'on' | 'wordWrapColumn' | 'bounded';
export type LineNumbersMode = 'on' | 'off' | 'relative' | 'interval' | ((lineNumber: number) => string);
export { WrappingIndent };
export type { WordBreakMode };

export interface IEditorOptions {
  fontSize?: number;
  fontFamily?: string;
  lineHeight?: number;
  languageId?: string;
  filename?: string;
  tabSize?: number;
  indentSize?: number;
  detectIndentation?: boolean;
  guides?: IGuidesOptions;
  tokensProvider?: ILineTokensProvider;
  renderLineHighlight?: LineHighlightMode;
  matchBrackets?: 'always' | 'near' | 'never' | boolean;
  wordWrap?: WordWrapMode;
  wordWrapColumn?: number;
  wrappingIndent?: WrappingIndent;
  wordBreak?: WordBreakMode;
  folding?: boolean;
  lineNumbers?: LineNumbersMode;
  suggest?: ISuggestOptions;
  onDidChangeContent?: (buffer: ITextBuffer) => void;
  onSave?: (content: string) => void;
}

export class EditorView implements IEditorTouchHost {
  readonly rootElement: HTMLElement;
  readonly scrollContainer: HTMLElement;
  private readonly canvas: HTMLElement;
  private readonly linesContent: HTMLElement;
  readonly touchSelectionController: TouchSelectionController;
  readonly suggestController: SuggestController;
  readonly findController: FindController;
  readonly scrollbar: ViewScrollbar;

  buffer: ITextBuffer;
  private viewport: Viewport;
  private metrics: IFontMetrics;
  private options: IEditorOptions;

  private linesCollection: RenderedLinesCollection;
  private gutter: ViewGutter;
  private cursor: ViewCursor;
  private selectionOverlay: ViewSelection;
  private lineHighlight: ViewCurrentLineHighlight;
  private bracketMatch: ViewBracketMatch;
  private indentGuides: ViewIndentGuides;
  private viewDecorations: ViewDecorations;
  private occurrenceDecorations: ViewDecorations;
  private inputController: InputController;

  private selection: Selection = new Selection(1, 1, 1, 1);
  private isPointerDown: boolean = false;
  private didDragPointer: boolean = false;
  private isFocused: boolean = true;
  private selectionAnchor: Position = new Position(1, 1);
  private maxLineWidth: number = 0;
  private editStack: EditStack = new EditStack();
  private languageId: string = 'plaintext';
  private matchBrackets: 'always' | 'near' | 'never' | boolean =
    getEditorSettingDefault<'always' | 'near' | 'never'>('editor.matchBrackets');
  private tabSize: number = 4;
  private indentSize: number = 4;
  private offSide: boolean = false;
  private wordWrap: WordWrapMode = 'off';
  private wordWrapColumn: number = getEditorSettingDefault<number>('editor.wordWrapColumn');
  private wrappingIndent: WrappingIndent = WrappingIndent.Same;
  private wordBreak: WordBreakMode = 'normal';
  private projections: (ModelLineProjection | null | undefined)[] = [];
  private prefixSumComputer: PrefixSumComputer = new PrefixSumComputer([1]);
  private invalidBracketsTimer: ReturnType<typeof setTimeout> | null = null;
  private foldingTimer: ReturnType<typeof setTimeout> | null = null;
  private wrapTimer: ReturnType<typeof setTimeout> | null = null;
  private wrapGeneration: number = 0;
  private backgroundWrapCursor: number = 1;
  private hasPendingBackgroundWraps: boolean = false;
  private scrollRafId: number | null = null;
  private resolvedSuggestOptions: ISuggestOptions | null = null;
  private occurrenceCacheKey: string | null = null;
  private occurrenceCacheBuffer: ITextBuffer | null = null;
  private occurrenceLastSeenVersion: number | null = null;
  private occurrencesSuspended: boolean = false;
  private occurrenceLayerDirty: boolean = true;
  private isDisposed: boolean = false;
  private foldingEnabled: boolean = true;
  private lineNumbers: LineNumbersMode = 'on';
  private foldingMarkers?: FoldingMarkers;
  private foldingModel: FoldingModel = new FoldingModel();
  private tokensProviderUnsub: (() => void) | null = null;
  private lastLanguageAppliedForBuffer: ITextBuffer | null = null;
  private lastUpdatedTokensBuffer: ITextBuffer | null = null;
  private lastUpdatedTokensProvider: ILineTokensProvider | null = null;
  private lastUpdatedProviderLanguage: string | undefined = undefined;

  private readonly viewLineDataProvider: IViewLineDataProvider = {
    getLineContent: (line: number) => this.getViewLineContent(line),
    getLineLength: (line: number) => this.getViewLineLength(line),
    getLineTokens: (line: number) => this.getViewLineTokens(line),
    getInvalidBrackets: (line: number) => this.getViewLineInvalidBrackets(line),
    isLineCollapsed: (line: number) => {
      if (!this.foldingModel.hasCollapsedFolds()) return false;
      const loc = this.getViewLineLocation(line);
      return loc.outputLineIndex === 0 && this.foldingModel.isHeaderCollapsed(loc.modelLineNumber);
    },
  };

  constructor(targetElement: HTMLElement, buffer: ITextBuffer, options: IEditorOptions = {}) {
    this.buffer = buffer;
    this.options = options;
    this.wordWrap = options.wordWrap ?? getEditorSettingDefault<WordWrapMode>('editor.wordWrap');
    this.wordWrapColumn = options.wordWrapColumn ?? getEditorSettingDefault<number>('editor.wordWrapColumn');
    this.wrappingIndent =
      typeof options.wrappingIndent === 'string'
        ? wrappingIndentFromSetting(options.wrappingIndent)
        : options.wrappingIndent ??
          wrappingIndentFromSetting(getEditorSettingDefault<string>('editor.wrappingIndent'));
    this.wordBreak = options.wordBreak ?? getEditorSettingDefault<WordBreakMode>('editor.wordBreak');
    this.foldingEnabled = options.folding ?? getEditorSettingDefault<boolean>('editor.folding');
    this.lineNumbers = options.lineNumbers ?? getEditorSettingDefault<LineNumbersMode>('editor.lineNumbers');

    const registry = LanguageConfigurationRegistry.getInstance();
    if (options.filename) {
      this.languageId = registry.getLanguageIdByFilename(options.filename);
    } else if (options.languageId || (options as any).language) {
      this.languageId = options.languageId || (options as any).language;
    }

    // 1. Measure Font
    this.metrics = FontMetrics.measure(
      options.fontFamily ?? getEditorSettingDefault<string>('editor.fontFamily'),
      options.fontSize ?? getEditorSettingDefault<number>('editor.fontSize'),
      options.lineHeight
    );

    // 2. Initialize Viewport (Monaco layout info computation)
    this.viewport = new Viewport(this.metrics.lineHeight, this.metrics.charWidth, this.metrics.spaceWidth);
    this.viewport.gutterWidth = this.viewport.computeGutterWidth(
      this.buffer.getLineCount(),
      this.lineNumbers !== 'off'
    );

    // 3. Construct DOM structure
    this.rootElement = document.createElement('div');
    this.rootElement.className = 'mythic-editor';
    this.rootElement.style.fontSize = `${this.metrics.fontSize}px`;

    this.scrollContainer = document.createElement('div');
    this.scrollContainer.className = 'mythic-scroll-container';

    this.canvas = document.createElement('div');
    this.canvas.className = 'mythic-canvas';

    this.linesContent = document.createElement('div');
    this.linesContent.className = 'mythic-lines-content';
    this.linesContent.style.left = `${this.viewport.gutterWidth}px`;

    // 4. Subsystem Components
    let initialTokensProvider = options.tokensProvider;
    if (initialTokensProvider && 'update' in initialTokensProvider && typeof (initialTokensProvider as any).update === 'function') {
      (initialTokensProvider as any).update(this.buffer);
      this.recordTokensProviderUpdate(initialTokensProvider);
    }

    this.gutter = new ViewGutter(this.viewport);
    this.linesCollection = new RenderedLinesCollection(this.linesContent, this.viewport, initialTokensProvider);
    this.bindTokensProviderAsyncUpdate(initialTokensProvider ?? null);
    this.cursor = new ViewCursor(this.viewport);
    this.selectionOverlay = new ViewSelection(this.viewport);
    this.lineHighlight = new ViewCurrentLineHighlight(
      this.viewport,
      options.renderLineHighlight ?? getEditorSettingDefault<LineHighlightMode>('editor.renderLineHighlight')
    );
    this.bracketMatch = new ViewBracketMatch(this.viewport);
    this.indentGuides = new ViewIndentGuides(this.viewport, options.guides);
    this.viewDecorations = new ViewDecorations(this.viewport);
    this.occurrenceDecorations = new ViewDecorations(this.viewport);
    if (options.matchBrackets !== undefined) {
      this.matchBrackets = options.matchBrackets;
    }
    this.resolveIndentationOptions();

    // Input Controller
    this.inputController = new InputController(this.viewport, {
      onType: (text) => this.handleType(text),
      onDeleteBackward: () => this.handleDeleteBackward(),
      onDeleteForward: () => this.handleDeleteForward(),
      onEnter: () => this.handleEnter(),
      onTab: () => this.handleType('    '),
      onArrow: (dir, shift) => this.handleArrow(dir, shift),
      onBeforeKeyDown: (e) =>
        this.suggestController.handleKeyDown(e) || this.handleFindKeyDown(e),
      onCompositionStart: () => this.suggestController.onDidCompositionStart(),
      onCompositionEnd: () => this.suggestController.onDidCompositionEnd(),
      onSelectionOffsetChange: (startOff, endOff) => this.handleInputSelectionOffsetChange(startOff, endOff),
      onReplaceRange: (startOff, endOff, text) => {
        const range = this.buffer.getRangeAt(startOff, Math.max(0, endOff - startOff));
        this.applyTransactionalEdit([{ range, text }], undefined, true, true);
      },
      onSave: () => this.options.onSave?.(this.buffer.getText()),
      onUndo: () => this.undo(),
      onRedo: () => this.redo()
    });

    // Assemble DOM
    this.linesContent.appendChild(this.lineHighlight.element);
    this.linesContent.appendChild(this.viewDecorations.element);
    this.linesContent.appendChild(this.occurrenceDecorations.element);
    this.linesContent.appendChild(this.indentGuides.container);
    this.linesContent.appendChild(this.selectionOverlay.container);
    this.linesContent.appendChild(this.bracketMatch.container);
    this.linesContent.appendChild(this.cursor.element);
    this.linesContent.appendChild(this.inputController.textArea);

    this.canvas.appendChild(this.gutter.container);
    this.canvas.appendChild(this.linesContent);
    this.scrollContainer.appendChild(this.canvas);
    this.rootElement.appendChild(this.scrollContainer);
    targetElement.appendChild(this.rootElement);

    // Scrollbar overlay: the native scroll container remains the source of
    // truth for scroll position and dimensions. The overlay only reads them
    // and writes back desired positions when its sliders are dragged.
    const scrollbarHost: IScrollbarHost = {
      getDimensions: () => ({
        viewportWidth: this.scrollContainer.clientWidth || this.viewport.width,
        viewportHeight: this.scrollContainer.clientHeight || this.viewport.height,
        scrollWidth: this.scrollContainer.scrollWidth,
        scrollHeight: this.scrollContainer.scrollHeight,
      }),
      getPosition: () => ({
        scrollTop: this.scrollContainer.scrollTop,
        scrollLeft: this.scrollContainer.scrollLeft,
      }),
      setPosition: (position) => {
        if (position.scrollTop !== undefined) {
          this.scrollContainer.scrollTop = position.scrollTop;
          this.viewport.scrollTop = position.scrollTop;
        }
        if (position.scrollLeft !== undefined) {
          const scrollLeft = this.isViewportWrapping() ? 0 : position.scrollLeft;
          this.scrollContainer.scrollLeft = scrollLeft;
          this.viewport.scrollLeft = scrollLeft;
        }
      },
    };
    this.scrollbar = new ViewScrollbar(scrollbarHost);
    this.rootElement.appendChild(this.scrollbar.element);

    // 5. Setup Listeners, Mobile Touch Controller & Suggest Controller
    this.bindEvents();
    this.touchSelectionController = new TouchSelectionController(this);
    this.suggestController = new SuggestController(
      {
        getBuffer: () => this.buffer,
        getSelection: () => this.selection,
        getLanguageId: () => this.languageId,
        hasFocus: () => this.isFocused,
        getOptions: () => {
          if (!this.resolvedSuggestOptions) {
            this.resolvedSuggestOptions = resolveSuggestOptions(this.options.suggest);
          }
          return this.resolvedSuggestOptions;
        },
        getWordAtPosition: (pos) => this.getWordAtPosition(pos),
        getTokensProvider: () => this.linesCollection.getTokensProvider(),
        getScrolledVisiblePosition: (pos) => this.getScrolledVisiblePosition(pos),
        getViewportBounds: () => ({
          width: this.viewport.width || this.rootElement.clientWidth || 800,
          height: this.viewport.height || this.rootElement.clientHeight || 600
        }),
        getFontInfo: () => ({
          fontFamily: this.metrics.fontFamily,
          fontSize: this.metrics.fontSize,
          lineHeight: this.metrics.lineHeight
        }),
        getIndentationSettings: () => ({
          tabSize: this.tabSize,
          insertSpaces: true
        }),
        setSelection: (sel, origin) => {
          this.touchSelectionController?.setSuppressSelectionUi(true);
          this.setSelection(sel, origin);
        },
        applyTransactionalEdit: (edits, finalSelection, undoStopBefore, undoStopAfter) =>
          this.applyTransactionalEdit(edits, finalSelection, undoStopBefore, undoStopAfter)
      },
      this.rootElement
    );

    this.findController = new FindController(
      {
        getBuffer: () => this.buffer,
        getSelection: () => this.selection,
        setSelection: (sel, origin) => {
          this.touchSelectionController?.setSuppressSelectionUi(true);
          this.setSelection(sel, origin);
        },
        revealRangeInCenter: (range) =>
          this.revealLine(range.startLineNumber, range.startColumn, true, true),
        getWordAtPosition: (pos) =>
          this.getWordAtPosition(new Position(pos.lineNumber, pos.column)),
        applyTransactionalEdit: (edits, finalSelection, undoStopBefore, undoStopAfter) => {
          this.applyTransactionalEdit(
            edits.map((e) => ({
              range: new Range(
                e.range.startLineNumber,
                e.range.startColumn,
                e.range.endLineNumber,
                e.range.endColumn
              ),
              text: e.text
            })),
            finalSelection,
            undoStopBefore ?? true,
            undoStopAfter ?? true
          );
        },
        getDecorations: () => this.viewDecorations,
        requestRender: () => this.render(),
        focusEditor: () => this.focus(),
        setTopPadding: (px, adjustScroll) => this.setTopPadding(px, adjustScroll)
      },
      this.rootElement
    );

    // 6. Initial Layout & Render (set dimensions before computing wraps so we only wrap once)
    const initRect = this.rootElement.getBoundingClientRect();
    const initWidth = initRect.width || this.rootElement.clientWidth || 800;
    const initHeight = initRect.height || this.rootElement.clientHeight || 600;
    this.viewport.setDimensions(initWidth, initHeight);
    this.maxLineWidth = this.isViewportWrapping() ? 0 : this.computeMaxLineWidth();
    this.recomputeWraps();
    if (this.buffer.getLineCount() <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES) {
      this.updateInvalidBrackets();
      this.updateFoldingRanges();
    } else {
      this.linesCollection.setInvalidBrackets([]);
      this.scheduleInvalidBracketsUpdate();
      this.scheduleFoldingUpdate();
    }
    this.lastLanguageAppliedForBuffer = this.buffer;
    this.updateCanvasHeight();
    this.lineHighlight?.updateWidth(Math.max(this.maxLineWidth, this.viewport.width));
    this.render();
  }

  private bindTokensProviderAsyncUpdate(provider: ILineTokensProvider | null | undefined): void {
    if (this.tokensProviderUnsub) {
      this.tokensProviderUnsub();
      this.tokensProviderUnsub = null;
    }
    if (provider && typeof provider.onAsyncUpdate === 'function') {
      this.tokensProviderUnsub = provider.onAsyncUpdate(() => {
        if (this.linesCollection.getTokensProvider() !== provider) return;
        const totalViewLines = this.getTotalViewLines();
        const visible = this.viewport.getVisibleLines(totalViewLines);
        if (typeof provider.prepareViewport === 'function') {
          const startModel = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
          const endModel = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
          provider.prepareViewport(startModel, endModel);
        }
        this.linesCollection.refresh(this.viewLineDataProvider);
        this.scheduleInvalidBracketsUpdate();
        this.render();
      });
    }
  }

  private recordTokensProviderUpdate(provider: ILineTokensProvider | null): void {
    const isReady =
      provider && typeof (provider as any).isLanguageReady === 'function'
        ? Boolean((provider as any).isLanguageReady())
        : true;
    if (!isReady) {
      this.lastUpdatedTokensBuffer = null;
      this.lastUpdatedTokensProvider = null;
      this.lastUpdatedProviderLanguage = undefined;
      return;
    }
    this.lastUpdatedTokensBuffer = this.buffer;
    this.lastUpdatedTokensProvider = provider;
    this.lastUpdatedProviderLanguage =
      provider && typeof (provider as any).getLanguage === 'function'
        ? (provider as any).getLanguage()
        : undefined;
  }

  private shouldSkipTokensProviderUpdate(provider: ILineTokensProvider | null, expectedGrammar?: string): boolean {
    if (!provider || this.lastUpdatedTokensProvider !== provider || this.lastUpdatedTokensBuffer !== this.buffer) {
      return false;
    }
    if (typeof (provider as any).isLanguageReady === 'function' && !(provider as any).isLanguageReady()) {
      return false;
    }
    if (expectedGrammar !== undefined) {
      const currentProviderLang =
        typeof (provider as any).getLanguage === 'function' ? (provider as any).getLanguage() : undefined;
      return currentProviderLang === expectedGrammar && this.lastUpdatedProviderLanguage === expectedGrammar;
    }
    return false;
  }

  getBuffer(): ITextBuffer {
    return this.buffer;
  }

  /**
   * Applies atomic range edits transactionally with undo/redo history,
   * syntax/wrap refresh, re-render, and `onDidChangeContent` notification.
   */
  applyEdits(edits: IEditorEdit[]): boolean {
    if (!Array.isArray(edits) || edits.length === 0) return false;
    const txEdits: ITransactionalEditItem[] = edits.map(edit => {
      const r = edit.range;
      return {
        range: new Range(r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn),
        text: edit.text ?? ''
      };
    });
    this.applyTransactionalEdit(txEdits, undefined, true, true);
    return true;
  }

  setDecorations(owner: string, key: string, items: IDecorationItem[]): void {
    this.viewDecorations.setDecorations(owner, key, items);
    this.render(true);
  }

  clearDecorations(owner: string, key: string): void {
    this.viewDecorations.clearDecorations(owner, key);
    this.render(true);
  }

  disposeDecorations(owner: string): void {
    this.viewDecorations.disposeOwner(owner);
    this.render(true);
  }

  dispose(): void {
    this.isDisposed = true;
    this.occurrenceDecorations.disposeOwner(OCCURRENCE_DECORATION_OWNER);
    this.occurrenceDecorations.element.innerHTML = '';
    this.scrollbar.dispose();
  }

  setBuffer(newBuffer: ITextBuffer): void {
    if (this.invalidBracketsTimer !== null) {
      clearTimeout(this.invalidBracketsTimer);
      this.invalidBracketsTimer = null;
    }
    if (this.foldingTimer !== null) {
      clearTimeout(this.foldingTimer);
      this.foldingTimer = null;
    }
    this.cancelBackgroundWraps();
    this.buffer = newBuffer;
    this.lastUpdatedTokensBuffer = null;
    this.editStack.clear();
    this.foldingModel.clear();
    this.suggestController.onDidBufferChange();
    if (this.findController?.isVisible()) {
      this.findController.research(false);
    }
    const provider = this.linesCollection.getTokensProvider();
    if (provider && 'update' in provider && typeof (provider as any).update === 'function') {
      (provider as any).update(this.buffer);
      this.recordTokensProviderUpdate(provider);
    }
    this.maxLineWidth = this.isViewportWrapping() ? 0 : this.computeMaxLineWidth();
    this.viewport.gutterWidth = this.viewport.computeGutterWidth(
      this.buffer.getLineCount(),
      this.lineNumbers !== 'off'
    );
    this.gutter.container.style.width = `${this.viewport.gutterWidth}px`;
    this.linesContent.style.left = `${this.viewport.gutterWidth}px`;
    this.linesCollection.flush();
    this.gutter.flush();
    this.indentGuides.flush();
    this.bracketMatch.clear();
    this.selection = new Selection(1, 1, 1, 1);
    this.scrollContainer.scrollTop = 0;
    this.scrollContainer.scrollLeft = 0;
    this.viewport.scrollTop = 0;
    this.viewport.scrollLeft = 0;
    this.resolveIndentationOptions();
    const rect = this.rootElement.getBoundingClientRect();
    const width = rect.width || this.rootElement.clientWidth || 800;
    const height = rect.height || this.rootElement.clientHeight || 600;
    this.viewport.setDimensions(width, height);
    this.recomputeWraps();
    if (this.buffer.getLineCount() <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES) {
      this.updateInvalidBrackets();
      this.updateFoldingRanges();
    } else {
      this.linesCollection.setInvalidBrackets([]);
      this.scheduleInvalidBracketsUpdate();
      this.scheduleFoldingUpdate();
    }
    this.lastLanguageAppliedForBuffer = this.buffer;
    this.updateCanvasHeight();
    this.lineHighlight?.updateWidth(Math.max(this.maxLineWidth, this.viewport.width));
    this.render();
  }

  setTokensProvider(provider: ILineTokensProvider | null): void {
    const registry = LanguageConfigurationRegistry.getInstance();
    const expectedGrammar = registry.getGrammarName(this.languageId);
    if (
      provider === this.linesCollection.getTokensProvider() &&
      this.shouldSkipTokensProviderUpdate(provider, expectedGrammar)
    ) {
      return;
    }

    this.bindTokensProviderAsyncUpdate(provider);
    if (provider && 'update' in provider && typeof (provider as any).update === 'function') {
      (provider as any).update(this.buffer);
      this.recordTokensProviderUpdate(provider);
    } else {
      this.lastUpdatedTokensProvider = provider;
      this.lastUpdatedTokensBuffer = this.buffer;
      this.lastUpdatedProviderLanguage = undefined;
    }
    this.linesCollection.setTokensProvider(provider);
    this.scheduleInvalidBracketsUpdate();
    if (provider && typeof provider.prepareViewport === 'function') {
      const visible = this.viewport.getVisibleLines(this.getTotalViewLines());
      const startModel = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
      const endModel = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
      provider.prepareViewport(startModel, endModel);
    }
    this.linesCollection.refresh(this.viewLineDataProvider);
    this.render();
  }

  setLanguage(langOrFilename: string): void {
    const registry = LanguageConfigurationRegistry.getInstance();
    const resolvedLang = langOrFilename.includes('.')
      ? registry.getLanguageIdByFilename(langOrFilename)
      : langOrFilename;

    const grammarName = registry.getGrammarName(resolvedLang);
    const currentProvider = this.linesCollection.getTokensProvider();

    if (resolvedLang === this.languageId && this.lastLanguageAppliedForBuffer === this.buffer) {
      if (!currentProvider || this.shouldSkipTokensProviderUpdate(currentProvider, grammarName)) {
        return;
      }
    }

    this.languageId = resolvedLang;
    this.resolveIndentationOptions();
    if (this.buffer.getLineCount() <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES) {
      if (this.foldingTimer !== null) {
        clearTimeout(this.foldingTimer);
        this.foldingTimer = null;
      }
      this.updateFoldingRanges();
    } else {
      this.scheduleFoldingUpdate();
    }
    this.lastLanguageAppliedForBuffer = this.buffer;
    this.applyFoldsToPrefixSum();

    if (currentProvider && 'setLanguage' in currentProvider && typeof (currentProvider as any).setLanguage === 'function') {
      const langSwitched = (currentProvider as any).setLanguage(grammarName);
      if ('update' in currentProvider && typeof (currentProvider as any).update === 'function') {
        if (langSwitched === false || !this.shouldSkipTokensProviderUpdate(currentProvider, grammarName)) {
          (currentProvider as any).update(this.buffer);
          this.recordTokensProviderUpdate(currentProvider);
        }
      }
      if (langSwitched !== false && typeof currentProvider.prepareViewport === 'function') {
        const visible = this.viewport.getVisibleLines(this.getTotalViewLines());
        const startModel = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
        const endModel = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
        currentProvider.prepareViewport(startModel, endModel);
      }
      this.linesCollection.refresh(this.viewLineDataProvider);
    }
    this.render();
    this.suggestController.onDidLanguageChange();
  }

  getLanguageId(): string {
    return this.languageId;
  }

  // --- Public Suggest & Snippet API ---
  registerCompletionProvider(
    provider: ICompletionProvider,
    languageIds: string[] | string = '*'
  ): IDisposable {
    return this.suggestController.registerCompletionProvider(provider, languageIds);
  }

  triggerSuggest(triggerCharacter?: string): void {
    this.suggestController.triggerSuggest(triggerCharacter);
  }

  acceptSuggestion(): boolean {
    return this.suggestController.acceptSuggestion();
  }

  dismissSuggest(): void {
    this.suggestController.cancelSuggest();
  }

  insertSnippet(template: string): void {
    this.suggestController.insertSnippet(template);
  }

  getSuggestController(): SuggestController {
    return this.suggestController;
  }

  private applyTransactionalEdit(
    edits: ITransactionalEditItem[],
    finalSelection: Selection | undefined,
    undoStopBefore: boolean,
    undoStopAfter: boolean
  ): number[] {
    if (edits.length === 0) {
      if (finalSelection) {
        this.setSelection(finalSelection);
      }
      return [];
    }

    if (undoStopBefore) {
      this.editStack.pushStackElement();
    }

    const beforeSelection = this.selection;
    const prevLineCount = this.buffer.getLineCount();

    const sortedEdits = [...edits].sort((a, b) => {
      if (a.range.startLineNumber !== b.range.startLineNumber) {
        return a.range.startLineNumber - b.range.startLineNumber;
      }
      return a.range.startColumn - b.range.startColumn;
    });

    const snapshots = sortedEdits.map(edit => {
      const startPos = new Position(edit.range.startLineNumber, edit.range.startColumn);
      const endPos = new Position(edit.range.endLineNumber, edit.range.endColumn);
      const origStart = this.buffer.getOffsetAt(startPos);
      const origEnd = this.buffer.getOffsetAt(endPos);
      const oldText = this.buffer.getValueInRange(edit.range);
      return { origStart, origEnd, oldText, newText: edit.text };
    });

    let offsetDelta = 0;
    const appliedStartOffsets: number[] = [];
    const treeEdits: ITreeSitterEdit[] = [];
    const pendingChanges: TextChange[] = [];
    let minChangedLine = Number.MAX_SAFE_INTEGER;
    let maxNewEndLine = 1;
    let lastEndOffset = 0;

    for (const snap of snapshots) {
      const startOffset = snap.origStart + offsetDelta;
      const oldEndOffset = snap.origEnd + offsetDelta;
      const startPos = this.buffer.getPositionAt(startOffset);
      const oldEndPos = this.buffer.getPositionAt(oldEndOffset);
      minChangedLine = Math.min(minChangedLine, startPos.lineNumber);

      const beforeLen = this.buffer.getLength();
      if (snap.oldText.length > 0) {
        this.buffer.delete(startOffset, snap.oldText.length);
      }
      if (snap.newText.length > 0) {
        this.buffer.insert(startOffset, snap.newText);
      }
      const insertedLen = this.buffer.getLength() - beforeLen + snap.oldText.length;
      const newEndOffset = startOffset + insertedLen;
      const newEndPos = this.buffer.getPositionAt(newEndOffset);
      maxNewEndLine = Math.max(maxNewEndLine, newEndPos.lineNumber);
      lastEndOffset = newEndOffset;

      treeEdits.push({
        startIndex: startOffset,
        oldEndIndex: oldEndOffset,
        newEndIndex: newEndOffset,
        startPosition: { row: startPos.lineNumber - 1, column: startPos.column - 1 },
        oldEndPosition: { row: oldEndPos.lineNumber - 1, column: oldEndPos.column - 1 },
        newEndPosition: { row: newEndPos.lineNumber - 1, column: newEndPos.column - 1 }
      });

      pendingChanges.push(new TextChange(startOffset, snap.oldText, startOffset, snap.newText));
      appliedStartOffsets.push(startOffset);
      offsetDelta += insertedLen - snap.oldText.length;
    }

    const resolvedSelection = finalSelection ?? (() => {
      const endPos = this.buffer.getPositionAt(lastEndOffset);
      return new Selection(endPos.lineNumber, endPos.column, endPos.lineNumber, endPos.column);
    })();

    for (const change of pendingChanges) {
      this.editStack.pushEdit(beforeSelection, resolvedSelection, change);
    }

    if (undoStopAfter) {
      this.editStack.pushStackElement();
    }

    this.applySelectionState(resolvedSelection);
    const endModelLineAfter = Math.max(
      minChangedLine === Number.MAX_SAFE_INTEGER ? 1 : minChangedLine,
      maxNewEndLine,
      resolvedSelection.positionLineNumber,
      resolvedSelection.selectionStartLineNumber
    );
    this.refreshLines({
      startModelLine: minChangedLine === Number.MAX_SAFE_INTEGER ? 1 : minChangedLine,
      prevLineCount,
      endModelLineAfter,
      treeEdits
    });
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);

    return appliedStartOffsets;
  }

  toggleLineComment(): boolean {
    const registry = LanguageConfigurationRegistry.getInstance();
    const comments = registry.getComments(this.languageId);
    const token = comments?.lineComment;
    if (!token) return false;

    const prefix = token.endsWith(' ') ? token : token + ' ';
    const startLine = Math.min(this.selection.selectionStartLineNumber, this.selection.positionLineNumber);
    const endLine = Math.max(this.selection.selectionStartLineNumber, this.selection.positionLineNumber);

    let allCommented = true;
    for (let line = startLine; line <= endLine; line++) {
      const content = this.buffer.getLineContent(line);
      const trimmed = content.trimStart();
      if (trimmed.length > 0 && !trimmed.startsWith(token)) {
        allCommented = false;
        break;
      }
    }

    const prevLineCount = this.buffer.getLineCount();
    const treeEdits: ITreeSitterEdit[] = [];
    this.editStack.pushStackElement();

    for (let line = startLine; line <= endLine; line++) {
      const content = this.buffer.getLineContent(line);
      const startOffset = this.buffer.getOffsetAt(new Position(line, 1));

      if (allCommented) {
        const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = content.match(new RegExp(`^(\\s*)${escaped}\\s?`));
        if (match) {
          const deleteLen = match[0].length - match[1].length;
          const deleteOffset = startOffset + match[1].length;
          const col = match[1].length;
          treeEdits.push({
            startIndex: deleteOffset,
            oldEndIndex: deleteOffset + deleteLen,
            newEndIndex: deleteOffset,
            startPosition: { row: line - 1, column: col },
            oldEndPosition: { row: line - 1, column: col + deleteLen },
            newEndPosition: { row: line - 1, column: col }
          });
          this.buffer.delete(deleteOffset, deleteLen);
          this.editStack.pushEdit(
            this.selection,
            this.selection,
            new TextChange(deleteOffset, match[0].slice(match[1].length), deleteOffset, '')
          );
        }
      } else {
        const match = content.match(/^(\s*)/);
        const indentLen = match ? match[1].length : 0;
        const insertOffset = startOffset + indentLen;
        treeEdits.push({
          startIndex: insertOffset,
          oldEndIndex: insertOffset,
          newEndIndex: insertOffset + prefix.length,
          startPosition: { row: line - 1, column: indentLen },
          oldEndPosition: { row: line - 1, column: indentLen },
          newEndPosition: { row: line - 1, column: indentLen + prefix.length }
        });
        this.buffer.insert(insertOffset, prefix);
        this.editStack.pushEdit(
          this.selection,
          this.selection,
          new TextChange(insertOffset, '', insertOffset, prefix)
        );
      }
    }

    this.editStack.pushStackElement();
    this.refreshLines({ startModelLine: startLine, prevLineCount, endModelLineAfter: endLine, treeEdits });
    const clampedStartCol = Math.min(
      this.selection.selectionStartColumn,
      this.buffer.getLineLength(this.selection.selectionStartLineNumber) + 1
    );
    const clampedPosCol = Math.min(
      this.selection.positionColumn,
      this.buffer.getLineLength(this.selection.positionLineNumber) + 1
    );
    if (
      clampedStartCol !== this.selection.selectionStartColumn ||
      clampedPosCol !== this.selection.positionColumn
    ) {
      this.applySelectionState(
        new Selection(
          this.selection.selectionStartLineNumber,
          clampedStartCol,
          this.selection.positionLineNumber,
          clampedPosCol
        )
      );
    }
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    return true;
  }

  getTokensProvider(): ILineTokensProvider | null {
    return this.linesCollection.getTokensProvider();
  }

  private getBracketSearchTokenProvider(): ILineTokensProvider | undefined {
    const provider = this.linesCollection.getTokensProvider();
    if (!provider) return undefined;
    if (typeof provider.getLineTokensIfCached === 'function') {
      const fn = provider.getLineTokensIfCached.bind(provider);
      return { getLineTokens: fn };
    }
    return provider;
  }

  getInvalidBrackets(): IInvalidBracket[] {
    const provider = this.linesCollection.getTokensProvider();
    const lineCount = this.buffer.getLineCount();
    if (provider && typeof provider.prepareViewport === 'function' && lineCount <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES) {
      provider.prepareViewport(1, lineCount);
    }
    return BracketMatching.getInvalidBrackets(this.buffer, undefined, this.getBracketSearchTokenProvider());
  }

  private static readonly SYNC_BRACKET_SCAN_MAX_LINES = 500;

  private updateInvalidBrackets(): void {
    const provider = this.linesCollection.getTokensProvider();
    const lineCount = this.buffer.getLineCount();
    if (provider && typeof provider.prepareViewport === 'function' && lineCount <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES) {
      provider.prepareViewport(1, lineCount);
    }
    const invalidBrackets = BracketMatching.getInvalidBrackets(this.buffer, undefined, this.getBracketSearchTokenProvider());
    this.linesCollection.setInvalidBrackets(invalidBrackets);
  }

  private scheduleInvalidBracketsUpdate(): void {
    if (this.buffer.getLineCount() <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES) {
      if (this.invalidBracketsTimer !== null) {
        clearTimeout(this.invalidBracketsTimer);
        this.invalidBracketsTimer = null;
      }
      this.updateInvalidBrackets();
      return;
    }

    if (this.invalidBracketsTimer !== null) {
      clearTimeout(this.invalidBracketsTimer);
    }
    this.invalidBracketsTimer = setTimeout(() => {
      this.invalidBracketsTimer = null;
      this.updateInvalidBrackets();
      this.linesCollection.refresh(this.viewLineDataProvider);
      this.render();
    }, 60);
  }

  private updateFoldingRanges(): void {
    if (!this.foldingEnabled) {
      this.foldingModel.clear();
      return;
    }
    const regions = computeRanges(this.buffer, this.tabSize, this.offSide, this.foldingMarkers);
    const pos = this.selection.getPosition();
    this.foldingModel.update(regions, this.buffer.getLineCount(), {
      startsInside: (startLineNumber: number, endLineNumber: number) =>
        pos.lineNumber >= startLineNumber && pos.lineNumber <= endLineNumber
    });
  }

  private scheduleFoldingUpdate(): void {
    if (!this.foldingEnabled) return;
    const lineCount = this.buffer.getLineCount();
    // Always update synchronously for small files or when folds are active so line offsets stay exact
    if (lineCount <= EditorView.SYNC_BRACKET_SCAN_MAX_LINES || this.foldingModel.hasCollapsedFolds()) {
      if (this.foldingTimer !== null) {
        clearTimeout(this.foldingTimer);
        this.foldingTimer = null;
      }
      this.updateFoldingRanges();
      return;
    }

    if (this.foldingTimer !== null) {
      clearTimeout(this.foldingTimer);
    }
    this.foldingTimer = setTimeout(() => {
      this.foldingTimer = null;
      this.updateFoldingRanges();
      this.render();
    }, 60);
  }

  private applyFoldsToPrefixSum(): void {
    const lineCount = this.buffer.getLineCount();
    const hasFolds = this.foldingModel.hasCollapsedFolds();

    if (this.wordWrap === 'off' && !hasFolds) {
      return;
    }

    if (this.prefixSumComputer.getCount() !== lineCount) {
      const counts = new Uint32Array(lineCount);
      for (let i = 0; i < lineCount; i++) {
        counts[i] = this.wordWrap === 'off' ? 1 : (this.projections[i]?.getViewLineCount() ?? 1);
      }
      this.prefixSumComputer = new PrefixSumComputer(counts);
    } else {
      for (let i = 0; i < lineCount; i++) {
        const baseCount = this.wordWrap === 'off' ? 1 : (this.projections[i]?.getViewLineCount() ?? 1);
        this.prefixSumComputer.setValue(i, baseCount);
      }
    }

    if (hasFolds) {
      const collapsed = this.foldingModel.getCollapsedRanges();
      for (let i = 0; i < collapsed.length; i++) {
        const r = collapsed[i];
        const hideStart = Math.max(1, r.startLineNumber + 1);
        const hideEnd = Math.min(lineCount, r.endLineNumber);
        for (let line = hideStart; line <= hideEnd; line++) {
          this.prefixSumComputer.setValue(line - 1, 0);
        }
      }
    }
  }

  private syncFoldsAfterToggle(): void {
    this.applyFoldsToPrefixSum();
    const pos = this.selection.getPosition();
    const enclosing = this.foldingModel.findEnclosingCollapsedRange(pos.lineNumber);
    if (enclosing) {
      const headerLine = enclosing.startLineNumber;
      const col = this.buffer.getLineLength(headerLine) + 1;
      this.applySelectionState(new Selection(headerLine, col, headerLine, col));
    }
    this.linesCollection.flush();
    this.gutter.flush();
    this.indentGuides.flush();
    this.updateCanvasHeight();
    this.render();
  }

  // --- Public Code Folding API (VS Code Port) ---
  toggleFold(lineNumber?: number): boolean {
    if (!this.foldingEnabled) return false;
    const targetLine = lineNumber ?? this.selection.getPosition().lineNumber;
    if (!this.foldingModel.toggleAtLine(targetLine)) {
      return false;
    }
    this.syncFoldsAfterToggle();
    return true;
  }

  foldAt(lineNumber?: number): boolean {
    if (!this.foldingEnabled) return false;
    const targetLine = lineNumber ?? this.selection.getPosition().lineNumber;
    if (!this.foldingModel.foldAt(targetLine)) {
      return false;
    }
    this.syncFoldsAfterToggle();
    return true;
  }

  unfoldAt(lineNumber?: number): boolean {
    if (!this.foldingEnabled) return false;
    const targetLine = lineNumber ?? this.selection.getPosition().lineNumber;
    if (!this.foldingModel.unfoldAt(targetLine)) {
      return false;
    }
    this.syncFoldsAfterToggle();
    return true;
  }

  foldAll(): boolean {
    if (!this.foldingEnabled) return false;
    if (!this.foldingModel.foldAll()) {
      return false;
    }
    this.syncFoldsAfterToggle();
    return true;
  }

  unfoldAll(): boolean {
    if (!this.foldingEnabled) return false;
    if (!this.foldingModel.unfoldAll()) {
      return false;
    }
    this.syncFoldsAfterToggle();
    return true;
  }

  getFoldingRegions(): FoldingRegions {
    return this.foldingModel.regions;
  }

  isLineFolded(lineNumber: number): boolean {
    return this.foldingModel.isHeaderCollapsed(lineNumber);
  }

  isLineHidden(lineNumber: number): boolean {
    return this.foldingModel.isLineHidden(lineNumber);
  }

  private refreshLines(editInfo?: {
    startModelLine: number;
    prevLineCount: number;
    endModelLineAfter: number;
    treeEdits?: ITreeSitterEdit | ITreeSitterEdit[];
  }): void {
    const provider = this.linesCollection.getTokensProvider();
    if (provider && 'update' in provider && typeof (provider as any).update === 'function') {
      (provider as any).update(this.buffer, editInfo?.treeEdits);
    }

    const hadFolds = this.foldingModel.hasCollapsedFolds();

    if (editInfo) {
      this.scheduleInvalidBracketsUpdate();
      this.scheduleFoldingUpdate();
      const wrapInfo = this.updateWrapsAfterEdit(
        editInfo.startModelLine,
        editInfo.prevLineCount,
        editInfo.endModelLineAfter
      );
      if (hadFolds || this.foldingModel.hasCollapsedFolds()) {
        this.applyFoldsToPrefixSum();
        this.linesCollection.flush();
        this.gutter.flush();
        this.indentGuides.flush();
      }
      // Ensure visible lines are tokenized before refreshing rendered DOM lines
      if (provider && typeof provider.prepareViewport === 'function') {
        const totalViewLines = this.getTotalViewLines();
        const visible = this.viewport.getVisibleLines(totalViewLines);
        const startModel = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
        const endModel = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
        provider.prepareViewport(startModel, endModel);
      }
      if (!hadFolds && !this.foldingModel.hasCollapsedFolds() && wrapInfo.singleLineUnchangedWrapCount) {
        const viewStart = this.wordWrap === 'off'
          ? editInfo.startModelLine
          : this.prefixSumComputer.getViewLineNumber(editInfo.startModelLine, 0);
        const viewLineCount = this.wordWrap === 'off'
          ? 1
          : (this.projections[editInfo.startModelLine - 1]?.getViewLineCount() ?? 1);
        this.linesCollection.refresh(
          this.viewLineDataProvider,
          undefined,
          viewStart,
          viewStart + viewLineCount - 1
        );
        return;
      }
    } else {
      this.updateInvalidBrackets();
      this.recomputeWraps();
      this.updateFoldingRanges();
      this.applyFoldsToPrefixSum();
      if (provider && typeof provider.prepareViewport === 'function') {
        const totalViewLines = this.getTotalViewLines();
        const visible = this.viewport.getVisibleLines(totalViewLines);
        const startModel = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
        const endModel = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
        provider.prepareViewport(startModel, endModel);
      }
    }

    this.linesCollection.refresh(this.viewLineDataProvider);
  }

  // --- Monaco Word Wrap & Coordinate Translation Subsystem ---

  getWordWrap(): WordWrapMode {
    return this.wordWrap;
  }

  isViewportWrapping(): boolean {
    return this.wordWrap === 'on' || this.wordWrap === 'bounded';
  }

  setWordWrap(mode: WordWrapMode, column?: number): void {
    let changed = false;
    if (this.wordWrap !== mode) {
      this.wordWrap = mode;
      changed = true;
    }
    if (column !== undefined && this.wordWrapColumn !== column) {
      this.wordWrapColumn = column;
      changed = true;
    }
    if (changed) {
      if (this.isViewportWrapping()) {
        this.scrollContainer.scrollLeft = 0;
        this.viewport.scrollLeft = 0;
      }
      this.recomputeWraps();
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.layout();
      this.render();
    }
  }

  computeWrappingColumn(): number {
    if (this.wordWrap === 'wordWrapColumn') {
      return Math.max(1, this.wordWrapColumn);
    }
    // Leave buffer for gutter, vertical scrollbar (14px) and right margin (2px) - matching Monaco layoutInfo
    const availableWidth = Math.max(10, this.viewport.width - this.viewport.gutterWidth - 16);
    const charWidth = this.viewport.charWidth || 8;
    const computedCol = Math.max(1, Math.floor(availableWidth / charWidth));
    if (this.wordWrap === 'bounded') {
      return Math.min(Math.max(1, this.wordWrapColumn), computedCol);
    }
    return computedCol;
  }

  private static readonly SYNC_WRAP_MAX_LINES = 2000;
  private static readonly BG_WRAP_CHUNK_SIZE = 2500;

  private cancelBackgroundWraps(): void {
    this.wrapGeneration++;
    if (this.wrapTimer !== null) {
      clearTimeout(this.wrapTimer);
      this.wrapTimer = null;
    }
    this.hasPendingBackgroundWraps = false;
  }

  private computeAndStoreWrapForLine(lineNumber: number, wrappingColumn: number): number {
    const lineText = this.buffer.getLineContent(lineNumber);
    const breakData = LineBreaksComputer.createLineBreaks(
      lineNumber,
      lineText,
      this.tabSize,
      wrappingColumn,
      this.wrappingIndent,
      this.wordBreak
    );
    if (breakData) {
      const proj = new ModelLineProjection(breakData);
      this.projections[lineNumber - 1] = proj;
      return proj.getViewLineCount();
    }
    this.projections[lineNumber - 1] = null;
    return 1;
  }

  private ensureWrapsForRange(startModelLine: number, endModelLine: number): boolean {
    if (this.wordWrap === 'off' || !this.hasPendingBackgroundWraps) {
      return false;
    }
    const lineCount = this.buffer.getLineCount();
    if (this.projections.length !== lineCount || this.prefixSumComputer.getCount() !== lineCount) {
      return false;
    }
    const wrappingColumn = this.computeWrappingColumn();
    const clampedStart = Math.max(1, startModelLine);
    const clampedEnd = Math.min(lineCount, endModelLine);
    const hasFolds = this.foldingModel.hasCollapsedFolds();
    let changed = false;

    for (let i = clampedStart; i <= clampedEnd; i++) {
      if (this.projections[i - 1] !== undefined) {
        continue;
      }
      const viewCount = this.computeAndStoreWrapForLine(i, wrappingColumn);
      if (viewCount > 1 && !(hasFolds && this.foldingModel.isLineHidden(i))) {
        if (this.prefixSumComputer.setValue(i - 1, viewCount)) {
          changed = true;
        }
      }
    }
    return changed;
  }

  private scheduleBackgroundWraps(wrappingColumn: number, generation: number): void {
    this.backgroundWrapCursor = 1;
    let sinceLastHeightSync = 0;

    const processChunk = () => {
      this.wrapTimer = null;
      if (generation !== this.wrapGeneration || this.wordWrap === 'off') {
        return;
      }

      const lineCount = this.buffer.getLineCount();
      if (this.projections.length !== lineCount || this.prefixSumComputer.getCount() !== lineCount) {
        this.hasPendingBackgroundWraps = false;
        return;
      }

      const prevScrollTop = this.scrollContainer.scrollTop;
      let anchorModelLine = 1;
      let anchorViewBefore = 1;
      if (prevScrollTop > 0) {
        const visibleBefore = this.viewport.getVisibleLines(this.getTotalViewLines());
        anchorViewBefore = visibleBefore.startLineNumber;
        anchorModelLine = this.getViewLineLocation(anchorViewBefore).modelLineNumber;
      }

      const hasFolds = this.foldingModel.hasCollapsedFolds();
      const endLine = Math.min(lineCount, this.backgroundWrapCursor + EditorView.BG_WRAP_CHUNK_SIZE - 1);
      let chunkChanged = false;

      for (let i = this.backgroundWrapCursor; i <= endLine; i++) {
        if (this.projections[i - 1] !== undefined) {
          continue;
        }
        const viewCount = this.computeAndStoreWrapForLine(i, wrappingColumn);
        if (viewCount > 1 && !(hasFolds && this.foldingModel.isLineHidden(i))) {
          if (this.prefixSumComputer.setValue(i - 1, viewCount)) {
            chunkChanged = true;
          }
        }
      }

      this.backgroundWrapCursor = endLine + 1;
      sinceLastHeightSync += EditorView.BG_WRAP_CHUNK_SIZE;

      if (prevScrollTop > 0 && chunkChanged && anchorModelLine > 1) {
        const anchorViewAfter = this.convertModelPositionToViewPosition(new Position(anchorModelLine, 1)).lineNumber;
        const deltaViewLines = anchorViewAfter - anchorViewBefore;
        if (deltaViewLines !== 0) {
          const nextTop = Math.max(0, prevScrollTop + deltaViewLines * this.viewport.lineHeight);
          this.scrollContainer.scrollTop = nextTop;
          this.viewport.scrollTop = nextTop;
        }
      }

      if (this.backgroundWrapCursor <= lineCount) {
        if (chunkChanged && sinceLastHeightSync >= 10000) {
          sinceLastHeightSync = 0;
          this.updateCanvasHeight();
        }
        this.wrapTimer = setTimeout(processChunk, 0);
        return;
      }

      this.hasPendingBackgroundWraps = false;
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.updateCanvasHeight();
      this.render();
    };

    this.wrapTimer = setTimeout(processChunk, 0);
  }

  recomputeWraps(): void {
    this.cancelBackgroundWraps();
    const lineCount = this.buffer.getLineCount();
    if (this.wordWrap === 'off') {
      this.projections = [];
      this.prefixSumComputer = new PrefixSumComputer([]);
      return;
    }

    const wrappingColumn = this.computeWrappingColumn();

    if (lineCount <= EditorView.SYNC_WRAP_MAX_LINES) {
      const counts = new Uint32Array(lineCount);
      this.projections = new Array(lineCount);

      for (let i = 1; i <= lineCount; i++) {
        const viewCount = this.computeAndStoreWrapForLine(i, wrappingColumn);
        counts[i - 1] = viewCount;
      }
      this.prefixSumComputer = new PrefixSumComputer(counts);
      return;
    }

    // Large file viewport-first wrapping: wrap initial visible lines synchronously (<2ms)
    // and fill remaining lines in non-blocking chunks so file open never freezes.
    const counts = new Uint32Array(lineCount).fill(1);
    this.projections = new Array(lineCount);
    const visibleLineBudget = Math.max(200, Math.ceil((this.viewport.height || 600) / (this.viewport.lineHeight || 20)) + 120);
    const approxTopLine = Math.max(1, Math.floor((this.viewport.scrollTop || 0) / (this.viewport.lineHeight || 20)) + 1);
    const syncStart = Math.max(1, approxTopLine - 20);
    const syncEnd = Math.min(lineCount, syncStart + visibleLineBudget);

    for (let i = syncStart; i <= syncEnd; i++) {
      counts[i - 1] = this.computeAndStoreWrapForLine(i, wrappingColumn);
    }
    this.prefixSumComputer = new PrefixSumComputer(counts);
    this.hasPendingBackgroundWraps = true;
    this.scheduleBackgroundWraps(wrappingColumn, this.wrapGeneration);
  }

  private updateWrapsAfterEdit(
    startModelLine: number,
    prevLineCount: number,
    endModelLineAfter: number
  ): { singleLineUnchangedWrapCount: boolean } {
    const currLineCount = this.buffer.getLineCount();
    if (this.wordWrap === 'off') {
      return {
        singleLineUnchangedWrapCount: currLineCount === prevLineCount && startModelLine === endModelLineAfter
      };
    }

    // Fallback to full recompute if internal arrays aren't synchronized
    if (this.projections.length !== prevLineCount || this.prefixSumComputer.getCount() !== prevLineCount) {
      this.recomputeWraps();
      return { singleLineUnchangedWrapCount: false };
    }

    const lineDelta = currLineCount - prevLineCount;
    if (lineDelta === 0 && startModelLine === endModelLineAfter) {
      const changed = this.recomputeWrapForLine(startModelLine);
      return { singleLineUnchangedWrapCount: !changed };
    }

    const clampedStart = Math.max(1, Math.min(startModelLine, currLineCount));
    const clampedEndAfter = Math.max(clampedStart, Math.min(endModelLineAfter, currLineCount));
    const newAffectedCount = clampedEndAfter - clampedStart + 1;
    const oldAffectedCount = newAffectedCount - lineDelta;

    if (oldAffectedCount < 1) {
      this.recomputeWraps();
      return { singleLineUnchangedWrapCount: false };
    }

    const wrappingColumn = this.computeWrappingColumn();
    const newProjections: (ModelLineProjection | null)[] = new Array(newAffectedCount);
    const newCounts = new Uint32Array(newAffectedCount);

    for (let idx = 0; idx < newAffectedCount; idx++) {
      const modelLine = clampedStart + idx;
      const lineText = this.buffer.getLineContent(modelLine);
      const breakData = LineBreaksComputer.createLineBreaks(
        modelLine,
        lineText,
        this.tabSize,
        wrappingColumn,
        this.wrappingIndent,
        this.wordBreak
      );
      if (breakData) {
        const proj = new ModelLineProjection(breakData);
        newProjections[idx] = proj;
        newCounts[idx] = proj.getViewLineCount();
      } else {
        newProjections[idx] = null;
        newCounts[idx] = 1;
      }
    }

    const startIdx = clampedStart - 1;
    this.projections.splice(startIdx, oldAffectedCount, ...newProjections);

    if (oldAffectedCount === newAffectedCount) {
      for (let idx = 0; idx < newAffectedCount; idx++) {
        this.prefixSumComputer.setValue(startIdx + idx, newCounts[idx]);
      }
    } else {
      this.prefixSumComputer.removeValues(startIdx, oldAffectedCount);
      this.prefixSumComputer.insertValues(startIdx, newCounts);
      if (this.hasPendingBackgroundWraps && lineDelta < 0) {
        this.backgroundWrapCursor = Math.max(1, this.backgroundWrapCursor + lineDelta);
      }
    }

    return { singleLineUnchangedWrapCount: false };
  }

  recomputeWrapForLine(lineNumber: number): boolean {
    if (this.wordWrap === 'off') {
      return false;
    }
    const lineText = this.buffer.getLineContent(lineNumber);
    const wrappingColumn = this.computeWrappingColumn();
    const breakData = LineBreaksComputer.createLineBreaks(
      lineNumber,
      lineText,
      this.tabSize,
      wrappingColumn,
      this.wrappingIndent,
      this.wordBreak
    );
    let viewLineCount = 1;
    if (breakData) {
      const proj = new ModelLineProjection(breakData);
      this.projections[lineNumber - 1] = proj;
      viewLineCount = proj.getViewLineCount();
    } else {
      this.projections[lineNumber - 1] = null;
    }
    return this.prefixSumComputer.setValue(lineNumber - 1, viewLineCount);
  }

  getTotalViewLines(): number {
    if (this.wordWrap === 'off' && !this.foldingModel.hasCollapsedFolds()) {
      return this.buffer.getLineCount();
    }
    return this.prefixSumComputer.getTotalSum();
  }

  getViewLineLocation(viewLineNumber: number): { modelLineNumber: number; outputLineIndex: number } {
    if (this.wordWrap === 'off' && !this.foldingModel.hasCollapsedFolds()) {
      const clamped = Math.max(1, Math.min(viewLineNumber, this.buffer.getLineCount()));
      return { modelLineNumber: clamped, outputLineIndex: 0 };
    }
    return this.prefixSumComputer.getLocationAtViewLine(viewLineNumber);
  }

  getViewLineContent(viewLineNumber: number): string {
    const loc = this.getViewLineLocation(viewLineNumber);
    const modelText = this.buffer.getLineContent(loc.modelLineNumber);
    const proj = this.projections[loc.modelLineNumber - 1];
    if (!proj || !proj.breakData) {
      return modelText;
    }
    return proj.getViewLineContent(modelText, loc.outputLineIndex);
  }

  getViewLineLength(viewLineNumber: number): number {
    return this.getViewLineContent(viewLineNumber).length;
  }

  getViewLineTokens(viewLineNumber: number): ILineToken[] | undefined {
    const loc = this.getViewLineLocation(viewLineNumber);
    const provider = this.linesCollection.getTokensProvider();
    if (!provider) return undefined;

    const modelTokens = provider.getLineTokens(loc.modelLineNumber);
    if (!modelTokens || modelTokens.length === 0) return undefined;

    const proj = this.projections[loc.modelLineNumber - 1];
    if (!proj || !proj.breakData) {
      return modelTokens;
    }

    const { startOffset, endOffset } = proj.getOffsets(loc.outputLineIndex);
    const indentLen = loc.outputLineIndex > 0 ? proj.breakData.wrappedTextIndentLength : 0;
    const viewTokens: ILineToken[] = [];

    for (const t of modelTokens) {
      if (t.endIndex <= startOffset || t.startIndex >= endOffset) {
        continue;
      }
      const tokenStart = Math.max(startOffset, t.startIndex);
      const tokenEnd = Math.min(endOffset, t.endIndex);
      viewTokens.push({
        startIndex: indentLen + (tokenStart - startOffset),
        endIndex: indentLen + (tokenEnd - startOffset),
        type: t.type
      });
    }

    return viewTokens;
  }

  getViewLineInvalidBrackets(viewLineNumber: number): IInvalidBracket[] | undefined {
    const loc = this.getViewLineLocation(viewLineNumber);
    const modelBrackets = this.linesCollection.getInvalidBrackets(loc.modelLineNumber);
    if (!modelBrackets || modelBrackets.length === 0) return undefined;

    const proj = this.projections[loc.modelLineNumber - 1];
    if (!proj || !proj.breakData) {
      return modelBrackets;
    }

    const { startOffset, endOffset } = proj.getOffsets(loc.outputLineIndex);
    const indentLen = loc.outputLineIndex > 0 ? proj.breakData.wrappedTextIndentLength : 0;
    const viewBrackets: IInvalidBracket[] = [];

    for (const b of modelBrackets) {
      const bStart = b.range.startColumn - 1;
      const bEnd = b.range.endColumn - 1;
      if (bEnd <= startOffset || bStart >= endOffset) {
        continue;
      }
      const clampedStart = Math.max(startOffset, bStart);
      const clampedEnd = Math.min(endOffset, bEnd);
      viewBrackets.push({
        ...b,
        range: new Range(
          viewLineNumber,
          indentLen + (clampedStart - startOffset) + 1,
          viewLineNumber,
          indentLen + (clampedEnd - startOffset) + 1
        )
      });
    }

    return viewBrackets;
  }

  convertModelPositionToViewPosition(
    modelPos: Position,
    affinity: 'left' | 'right' = 'right'
  ): Position {
    if (this.wordWrap === 'off' && !this.foldingModel.hasCollapsedFolds()) {
      return modelPos;
    }
    const lineIndex = Math.max(0, Math.min(modelPos.lineNumber - 1, this.buffer.getLineCount() - 1));
    const proj = this.projections[lineIndex];
    if (!proj || !proj.breakData) {
      const viewLineNumber = this.prefixSumComputer.getViewLineNumber(lineIndex + 1, 0);
      return new Position(viewLineNumber, modelPos.column);
    }
    const res = proj.getViewPositionOfModelColumn(modelPos.column, affinity);
    const viewLineNumber = this.prefixSumComputer.getViewLineNumber(lineIndex + 1, res.outputLineIndex);
    return new Position(viewLineNumber, res.viewColumn);
  }

  convertViewPositionToModelPosition(viewPos: Position): Position {
    if (this.wordWrap === 'off' && !this.foldingModel.hasCollapsedFolds()) {
      const clampedLine = Math.max(1, Math.min(viewPos.lineNumber, this.buffer.getLineCount()));
      const maxCol = this.buffer.getLineLength(clampedLine) + 1;
      return new Position(clampedLine, Math.max(1, Math.min(viewPos.column, maxCol)));
    }
    const loc = this.getViewLineLocation(viewPos.lineNumber);
    const proj = this.projections[loc.modelLineNumber - 1];
    if (!proj || !proj.breakData) {
      const maxCol = this.buffer.getLineLength(loc.modelLineNumber) + 1;
      return new Position(loc.modelLineNumber, Math.max(1, Math.min(viewPos.column, maxCol)));
    }
    const modelCol = proj.getModelColumnOfViewColumn(loc.outputLineIndex, viewPos.column);
    return new Position(loc.modelLineNumber, modelCol);
  }

  convertModelRangeToViewRange(
    modelRange: Selection | { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }
  ): Selection {
    if (this.wordWrap === 'off' && !this.foldingModel.hasCollapsedFolds()) {
      return modelRange instanceof Selection
        ? modelRange
        : new Selection(modelRange.startLineNumber, modelRange.startColumn, modelRange.endLineNumber, modelRange.endColumn);
    }
    const isEmpty =
      modelRange.startLineNumber === modelRange.endLineNumber &&
      modelRange.startColumn === modelRange.endColumn;

    if (isEmpty) {
      const viewPos = this.convertModelPositionToViewPosition(
        new Position(modelRange.startLineNumber, modelRange.startColumn),
        'left'
      );
      return new Selection(viewPos.lineNumber, viewPos.column, viewPos.lineNumber, viewPos.column);
    } else {
      const start = this.convertModelPositionToViewPosition(
        new Position(modelRange.startLineNumber, modelRange.startColumn),
        'right'
      );
      const end = this.convertModelPositionToViewPosition(
        new Position(modelRange.endLineNumber, modelRange.endColumn),
        'left'
      );
      return new Selection(start.lineNumber, start.column, end.lineNumber, end.column);
    }
  }

  getViewPosition(pos: Position): Position {
    return this.convertModelPositionToViewPosition(pos);
  }

  getModelPosition(viewPos: Position): Position {
    return this.convertViewPositionToModelPosition(viewPos);
  }

  focus(): void {
    this.isFocused = true;
    this.inputController.focus();
    this.updateLineHighlightState();
  }

  blur(): void {
    this.isFocused = false;
    this.inputController.blur();
    this.updateLineHighlightState();
  }

  private getActiveLineHighlightRange(
    modelPos: Position = this.selection.getPosition(),
    viewPos: Position = this.convertModelPositionToViewPosition(modelPos)
  ): { activeViewLine: number; firstViewLine: number; lastViewLine: number } {
    const activeViewLine = viewPos.lineNumber;
    if (this.wordWrap === 'off') {
      return {
        activeViewLine,
        firstViewLine: activeViewLine,
        lastViewLine: activeViewLine
      };
    }

    const modelLineNumber = this.convertViewPositionToModelPosition(new Position(activeViewLine, 1)).lineNumber;
    const firstViewLine = this.convertModelPositionToViewPosition(new Position(modelLineNumber, 1), 'right').lineNumber;
    const lastViewLine = this.convertModelPositionToViewPosition(
      new Position(modelLineNumber, this.buffer.getLineLength(modelLineNumber) + 1),
      'left'
    ).lineNumber;

    return {
      activeViewLine,
      firstViewLine: Math.min(firstViewLine, lastViewLine, activeViewLine),
      lastViewLine: Math.max(firstViewLine, lastViewLine, activeViewLine)
    };
  }

  private updateLineHighlightOverlay(
    modelPos: Position = this.selection.getPosition(),
    viewPos: Position = this.convertModelPositionToViewPosition(modelPos)
  ): { activeViewLine: number; firstViewLine: number; lastViewLine: number } {
    const range = this.getActiveLineHighlightRange(modelPos, viewPos);
    this.lineHighlight.update(
      range.activeViewLine,
      this.selection.isEmpty(),
      this.isFocused,
      range.firstViewLine,
      range.lastViewLine
    );
    return range;
  }

  private updateLineHighlightState(): void {
    this.updateLineHighlightOverlay();
    this.updateBracketMatch();
    if (this.isFocused) {
      this.gutter.container.classList.remove('inactive');
    } else {
      this.gutter.container.classList.add('inactive');
    }
  }

  private shouldRenderGutterHighlight(): boolean {
    const mode = this.lineHighlight.getMode();
    return mode === 'all' || mode === 'gutter';
  }

  getSelection(): Selection {
    return this.selection;
  }

  getPosition(): Position {
    return this.selection.getPosition();
  }

  setPosition(pos: Position): void {
    this.setSelection(new Selection(pos.lineNumber, pos.column, pos.lineNumber, pos.column));
  }

  getSelectedText(): string {
    if (this.selection.isEmpty()) return '';
    return this.buffer.getValueInRange(this.selection);
  }

  selectAll(): void {
    const lineCount = this.buffer.getLineCount();
    const lastLineLen = this.buffer.getLineLength(lineCount);
    this.setSelection(new Selection(1, 1, lineCount, lastLineLen + 1));
  }

  getTargetAtClientPoint(clientX: number, clientY: number): { position: Position } {
    const contentRect = this.linesContent.getBoundingClientRect();
    const x = Math.max(0, clientX - contentRect.left);
    const y = Math.max(0, clientY - contentRect.top);

    const totalViewLines = this.getTotalViewLines();
    const viewLine = this.viewport.getLineNumberAtY(y, totalViewLines);
    const viewLineContent = this.getViewLineContent(viewLine);
    const viewLineLen = viewLineContent.length;

    // Attempt browser DOM caret hit-testing for sub-pixel accuracy on emojis / variable-width chars
    if (typeof document !== 'undefined') {
      const lineEl = this.linesCollection.getLineElement(viewLine);
      if (lineEl) {
        if (typeof (document as any).caretPositionFromPoint === 'function') {
          const caret = (document as any).caretPositionFromPoint(clientX, clientY);
          if (caret && caret.offsetNode && lineEl.contains(caret.offsetNode)) {
            const col = this.linesCollection.getColumnFromNodeOffset(viewLine, caret.offsetNode, caret.offset);
            if (col !== null) {
              const modelPos = this.convertViewPositionToModelPosition(new Position(viewLine, col));
              return { position: modelPos };
            }
          }
        } else if (typeof (document as any).caretRangeFromPoint === 'function') {
          const range = (document as any).caretRangeFromPoint(clientX, clientY);
          if (range && range.startContainer && lineEl.contains(range.startContainer)) {
            const col = this.linesCollection.getColumnFromNodeOffset(viewLine, range.startContainer, range.startOffset);
            if (col !== null) {
              const modelPos = this.convertViewPositionToModelPosition(new Position(viewLine, col));
              return { position: modelPos };
            }
          }
        }
      }
    }

    const col = this.viewport.getColumnAtX(x, viewLineLen, viewLineContent);
    const modelPos = this.convertViewPositionToModelPosition(new Position(viewLine, col));
    return { position: modelPos };
  }

  getWordAtPosition(pos: Position): { startColumn: number; endColumn: number; word: string } | null {
    const customPattern = LanguageConfigurationRegistry.getInstance().getLanguageConfiguration(
      this.languageId
    ).wordPattern;
    if (customPattern) {
      return getWordBoundsAtPosition(this.buffer, pos, customPattern);
    }

    const lineContent = this.buffer.getLineContent(pos.lineNumber);
    if (!lineContent || lineContent.length === 0) return null;
    const colIndex = Math.min(Math.max(0, pos.column - 1), lineContent.length);

    const isWordChar = (ch: string) => /[a-zA-Z0-9_$]/.test(ch);

    let targetIndex = colIndex;
    if (targetIndex >= lineContent.length || !isWordChar(lineContent[targetIndex])) {
      if (targetIndex > 0 && isWordChar(lineContent[targetIndex - 1])) {
        targetIndex = targetIndex - 1;
      } else {
        return null;
      }
    }

    let start = targetIndex;
    while (start > 0 && isWordChar(lineContent[start - 1])) {
      start--;
    }
    let end = targetIndex;
    while (end < lineContent.length && isWordChar(lineContent[end])) {
      end++;
    }

    if (start === end) return null;

    return {
      startColumn: start + 1,
      endColumn: end + 1,
      word: lineContent.slice(start, end)
    };
  }

  /**
   * Recompute word-occurrence highlights for the word under the cursor.
   * Returns true when the decoration set changed (callers that do not render
   * afterwards, such as setSelection, must render to paint the change).
   *
   * Suspension: a same-buffer version advance means the document was
   * edited (typing, delete, paste, undo/redo, direct buffer edits) — clear
   * highlights and stay suspended until the next navigation-origin
   * setSelection (see the origin handling there).
   * Buffer replacement is a RESET (rescope identity+version, then compute
   * normally at the new selection). Results are otherwise cached by
   * word + buffer revision so scroll renders stay O(1).
   *
   * Fallback limitation: custom buffers without getVersionId() get no
   * reliable suspension or same-length-edit detection (legacy
   * length/line-count cache key only).
   */
  /**
   * The word eligible for occurrence highlighting, or null when the current
   * selection is not a caret / range wholly inside a single word on one line
   * (VS Code WordHighlighter guard: the selection must be inside a word or
   * surround one word at most; multiline or beyond-word selections clear).
   */
  private getOccurrenceWord(): { word: string; startColumn: number; endColumn: number } | null {
    const start = this.selection.getStartPosition();
    const end = this.selection.getEndPosition();
    if (start.lineNumber !== end.lineNumber) return null;
    const word = this.getWordAtPosition(start);
    if (!word) return null;
    if (word.startColumn > start.column || end.column > word.endColumn) return null;
    return word;
  }

  /**
   * Transition to SUSPENDED, clearing any existing occurrence decorations.
   * Returns true when decorations were actually cleared (a repaint is due).
   * Used by version-advance detection and by edit-origin selection changes
   * that involve no buffer mutation (e.g. auto-close overtype).
   */
  private suspendOccurrences(): boolean {
    if (this.occurrencesSuspended) return false;
    this.occurrencesSuspended = true;
    const hadItems = this.occurrenceCacheKey !== null;
    this.occurrenceCacheKey = null;
    if (!hadItems) return false;
    this.occurrenceDecorations.clearDecorations(OCCURRENCE_DECORATION_OWNER, 'occurrences');
    this.occurrenceLayerDirty = true;
    return true;
  }

  private updateOccurrences(): boolean {
    if (this.isDisposed || !this.occurrenceDecorations) return false;

    const buffer = this.buffer;
    const versionId = typeof buffer.getVersionId === 'function' ? buffer.getVersionId() : null;
    const hadItems = this.occurrenceCacheKey !== null;

    if (this.occurrenceCacheBuffer !== buffer) {
      // Buffer replacement: RESET occurrence state for the new document.
      this.occurrenceCacheBuffer = buffer;
      this.occurrenceCacheKey = null;
      this.occurrenceLastSeenVersion = versionId;
      this.occurrencesSuspended = false;
      if (hadItems) {
        this.occurrenceDecorations.clearDecorations(OCCURRENCE_DECORATION_OWNER, 'occurrences');
        this.occurrenceLayerDirty = true;
      }
    } else if (
      versionId !== null &&
      this.occurrenceLastSeenVersion !== null &&
      versionId !== this.occurrenceLastSeenVersion
    ) {
      // Same buffer edited since last compute: suspend and clear (once).
      this.occurrenceLastSeenVersion = versionId;
      return this.suspendOccurrences();
    }

    if (this.occurrencesSuspended) {
      return false;
    }

    const word = this.getOccurrenceWord()?.word ?? null;
    const cacheKey = word === null
      ? null
      : versionId !== null
        ? `${word}|v${versionId}`
        : `${word}|${buffer.getLength()}|${buffer.getLineCount()}`;
    if (this.occurrenceCacheBuffer === buffer && this.occurrenceCacheKey === cacheKey) {
      return false;
    }
    this.occurrenceCacheBuffer = buffer;
    this.occurrenceCacheKey = cacheKey;
    if (versionId !== null) {
      this.occurrenceLastSeenVersion = versionId;
    }

    if (word === null) {
      this.occurrenceDecorations.clearDecorations(OCCURRENCE_DECORATION_OWNER, 'occurrences');
      this.occurrenceLayerDirty = true;
      return true;
    }

    const params = new SearchParams(word, false, true, USUAL_WORD_SEPARATORS);
    const lineCount = this.buffer.getLineCount();
    const range = new Range(1, 1, lineCount, this.buffer.getLineLength(lineCount) + 1);
    const matches = findMatches(this.buffer, params, range, false);
    this.occurrenceDecorations.setDecorations(
      OCCURRENCE_DECORATION_OWNER,
      'occurrences',
      matches.map((m) => ({
        startLineNumber: m.range.startLineNumber,
        startColumn: m.range.startColumn,
        endColumn: m.range.endColumn,
        kind: 'occurrence' as const,
      }))
    );
    this.occurrenceLayerDirty = true;
    return true;
  }

  getScrolledVisiblePosition(pos: Position): { top: number; left: number; height: number } | null {
    const viewPos = this.convertModelPositionToViewPosition(pos);
    const lineTop = this.viewport.topPadding + this.viewport.getLineTop(viewPos.lineNumber);
    const scrolledTop = lineTop - this.viewport.scrollTop;
    const lineHeight = this.viewport.lineHeight;

    const pixelLeft = this.getPixelOffsetForViewPosition(viewPos);
    const scrolledLeft = this.viewport.gutterWidth + pixelLeft - this.viewport.scrollLeft;

    return {
      top: scrolledTop,
      left: scrolledLeft,
      height: lineHeight
    };
  }

  getPixelOffsetForPosition(pos: Position): number {
    const viewPos = this.convertModelPositionToViewPosition(pos);
    return this.getPixelOffsetForViewPosition(viewPos);
  }

  getPixelOffsetForViewPosition(viewPos: Position): number {
    const viewLineContent = this.getViewLineContent(viewPos.lineNumber);
    const measuredLeft = this.linesCollection.getHorizontalOffset(viewPos.lineNumber, viewPos.column);
    if (measuredLeft !== null && (measuredLeft > 0 || viewPos.column === 1)) {
      return measuredLeft;
    }
    return this.viewport.getColumnLeft(viewPos.column, viewLineContent);
  }

  private applySelectionState(newSelection: Selection): void {
    this.selection = newSelection;
    this.touchSelectionController?.scheduleUiUpdate();
  }

  private snapOffsetToSurrogateBoundary(offset: number): number {
    const docLen = this.buffer.getLength();
    if (offset <= 0) return 0;
    if (offset >= docLen) return docLen;
    const pos = this.buffer.getPositionAt(offset);
    if (pos.column <= 1) return offset;
    const line = this.buffer.getLineContent(pos.lineNumber);
    const idx = pos.column - 1;
    if (idx > 0 && idx < line.length) {
      const code = line.charCodeAt(idx);
      const prev = line.charCodeAt(idx - 1);
      if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
        return offset - 1;
      }
    }
    return offset;
  }

  private snapPositionOutOfHiddenFold(pos: Position, movingForward: boolean): Position {
    if (!this.foldingModel.hasCollapsedFolds() || !this.foldingModel.isLineHidden(pos.lineNumber)) {
      return pos;
    }
    const enclosing = this.foldingModel.findEnclosingCollapsedRange(pos.lineNumber);
    if (!enclosing) return pos;
    if (movingForward) {
      const nextVisible = enclosing.endLineNumber + 1;
      if (nextVisible <= this.buffer.getLineCount() && !this.foldingModel.isLineHidden(nextVisible)) {
        return new Position(nextVisible, 1);
      }
    }
    const headerLen = this.buffer.getLineLength(enclosing.startLineNumber);
    return new Position(enclosing.startLineNumber, headerLen + 1);
  }

  private handleInputSelectionOffsetChange(startOffset: number, endOffset: number): void {
    const docLen = this.buffer.getLength();
    const prevOffset = this.buffer.getOffsetAt(this.selection.getPosition());
    const clampedStart = this.snapOffsetToSurrogateBoundary(Math.max(0, Math.min(startOffset, docLen)));
    const clampedEnd = this.snapOffsetToSurrogateBoundary(Math.max(0, Math.min(endOffset, docLen)));

    const movingForward = clampedEnd > prevOffset;
    const startPos = this.snapPositionOutOfHiddenFold(this.buffer.getPositionAt(clampedStart), movingForward);
    const endPos = this.snapPositionOutOfHiddenFold(this.buffer.getPositionAt(clampedEnd), movingForward);

    this.editStack.pushStackElement();
    // Suppress floating toolbar & handles when IME/Gboard creates a range selection (e.g. Backspace swipe-delete)
    this.touchSelectionController?.setSuppressSelectionUi(clampedStart !== clampedEnd);
    // Only reached via the InputController selectionchange listener, which
    // guarantees non-composing, text-unchanged cursor movement (e.g. Gboard
    // spacebar glide) — that is navigation, not an edit.
    this.setSelection(new Selection(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column));
    this.suggestController.onDidChangeSelection(this.selection, 'keyboard');
  }

  private syncInputContext(preserveWindowIfInside: boolean = false): void {
    const docLen = this.buffer.getLength();
    const selStartPos = this.selection.getStartPosition();
    const selEndPos = this.selection.getEndPosition();
    const selStart = this.buffer.getOffsetAt(selStartPos);
    const selEnd = this.buffer.getOffsetAt(selEndPos);

    if (selEnd - selStart > 256) {
      this.inputController.setContext('', 0, 0, selStart, false);
      return;
    }

    const WINDOW_RADIUS = 120;
    const MARGIN_THRESHOLD = 16;

    if (preserveWindowIfInside) {
      const existing = this.inputController.getContextWindow();
      const existingEnd = existing.baseOffset + existing.value.length;
      const leftMarginOk = existing.baseOffset === 0 || selStart - existing.baseOffset >= MARGIN_THRESHOLD;
      const rightMarginOk = existingEnd >= docLen || existingEnd - selEnd >= MARGIN_THRESHOLD;
      if (
        existing.value.length > 0 &&
        selStart >= existing.baseOffset &&
        selEnd <= existingEnd &&
        leftMarginOk &&
        rightMarginOk
      ) {
        this.inputController.setContext(
          existing.value,
          selStart - existing.baseOffset,
          selEnd - existing.baseOffset,
          existing.baseOffset,
          true
        );
        return;
      }
    }

    const winStart = this.snapOffsetToSurrogateBoundary(Math.max(0, selStart - WINDOW_RADIUS));
    const winEnd = this.snapOffsetToSurrogateBoundary(Math.min(docLen, selEnd + WINDOW_RADIUS));
    const startPos = this.buffer.getPositionAt(winStart);
    const endPos = this.buffer.getPositionAt(winEnd);
    const windowText =
      winEnd > winStart
        ? this.buffer.getValueInRange(new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column))
        : '';

    this.inputController.setContext(windowText, selStart - winStart, selEnd - winStart, winStart, true);
  }

  setSelection(newSelection: Selection, origin: 'navigation' | 'edit' = 'navigation'): void {
    this.selection = newSelection;
    if (newSelection.isEmpty()) {
      this.touchSelectionController?.setSuppressSelectionUi(false);
    }
    const pos = newSelection.getPosition();
    const viewPos = this.convertModelPositionToViewPosition(pos);
    const viewLineContent = this.getViewLineContent(viewPos.lineNumber);
    const pixelLeft = this.getPixelOffsetForViewPosition(viewPos);

    this.cursor.updatePosition(viewPos, viewLineContent, pixelLeft);
    this.inputController.updatePosition(viewPos, viewLineContent, pixelLeft);
    this.syncInputContext(true);

    const viewSelection = this.convertModelRangeToViewRange(newSelection);
    this.selectionOverlay.update(
      viewSelection,
      this.viewLineDataProvider,
      (line, col) => this.linesCollection.getHorizontalOffset(line, col)
    );

    const totalViewLines = this.getTotalViewLines();
    const visible = this.viewport.getVisibleLines(totalViewLines);
    const highlightRange = this.updateLineHighlightOverlay(pos, viewPos);
    this.updateGutter(visible.startLineNumber, visible.endLineNumber, highlightRange, pos.lineNumber);
    this.updateIndentGuides(visible.startLineNumber, visible.endLineNumber);
    this.updateBracketMatch();
    this.touchSelectionController?.scheduleUiUpdate();
    this.findController?.onDidChangeCursorPosition(pos);
    // Occurrence highlighting origin handling: navigation selections first
    // consume any pending edit detection, then unsuspend and recompute.
    // Edit-origin selections (IME sync, overtype, post-edit placements)
    // suspend without recomputing.
    let occurrencesChanged = false;
    if (origin === 'navigation') {
      occurrencesChanged = this.updateOccurrences();
      if (this.occurrencesSuspended && this.getOccurrenceWord() !== null) {
        this.occurrencesSuspended = false;
        this.occurrenceCacheKey = null;
        occurrencesChanged = true;
      }
    } else {
      occurrencesChanged = this.suspendOccurrences();
    }
    if (this.updateOccurrences()) {
      occurrencesChanged = true;
    }
    if (occurrencesChanged) {
      this.render(true);
    }
  }

  openFind(): void {
    this.findController.start();
  }

  openReplace(): void {
    this.findController.startReplace();
  }

  findNext(): boolean {
    return this.findController.moveToNextMatch();
  }

  findPrevious(): boolean {
    return this.findController.moveToPrevMatch();
  }

  closeFind(): void {
    this.findController.closeFindWidget();
  }

  setTopPadding(px: number, adjustScroll: boolean = true): void {
    const next = Math.max(0, Math.round(px));
    const prev = this.viewport.topPadding;
    const delta = next - prev;
    if (delta === 0) return;

    this.viewport.topPadding = next;
    this.canvas.style.boxSizing = 'border-box';
    this.canvas.style.paddingTop = next > 0 ? `${next}px` : '';
    this.linesContent.style.top = next > 0 ? `${next}px` : '0';
    this.updateCanvasHeight();

    if (adjustScroll) {
      const currentScroll = this.scrollContainer.scrollTop || this.viewport.scrollTop || 0;
      if (currentScroll > 0) {
        const nextScroll = Math.max(0, currentScroll + delta);
        this.scrollContainer.scrollTop = nextScroll;
        this.viewport.scrollTop = nextScroll;
      }
    }
    this.render();
  }

  private handleFindKeyDown(e: KeyboardEvent): boolean {
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        this.findController.start();
        return true;
      }
      if (e.key === 'h' || e.key === 'H') {
        e.preventDefault();
        this.findController.startReplace();
        return true;
      }
      if (e.key === 'F3') {
        e.preventDefault();
        this.findController.nextSelectionMatch(!e.shiftKey);
        return true;
      }
    }

    if (e.key === 'F3') {
      e.preventDefault();
      if (e.shiftKey) {
        this.findController.moveToPrevMatch();
      } else {
        this.findController.moveToNextMatch();
      }
      return true;
    }

    if (e.key === 'Escape' && this.findController.isVisible()) {
      e.preventDefault();
      this.findController.closeFindWidget();
      return true;
    }

    return false;
  }

  typeText(text: string): void {
    this.handleType(text);
  }

  handleKey(key: string): boolean {
    switch (key.toUpperCase()) {
      case 'UP':
        this.handleArrow('up', false);
        return true;
      case 'DOWN':
        this.handleArrow('down', false);
        return true;
      case 'LEFT':
        this.handleArrow('left', false);
        return true;
      case 'RIGHT':
        this.handleArrow('right', false);
        return true;
      case 'TAB':
        if (this.suggestController.isSuggestWidgetVisible) {
          this.suggestController.acceptSuggestion();
        } else if (this.suggestController.isInSnippet) {
          const nextSel = this.suggestController.snippetSession.nextTabStop(this.buffer);
          if (nextSel) {
            this.setSelection(nextSel);
          }
        } else {
          this.handleType('  ');
        }
        return true;
      case 'ESCAPE':
        if (this.suggestController.isSuggestWidgetVisible) {
          this.suggestController.cancelSuggest();
          return true;
        }
        if (this.suggestController.isInSnippet) {
          this.suggestController.snippetSession.cancel();
          return true;
        }
        return false;
      case 'ENTER':
        this.handleEnter();
        return true;
      case 'BACKSPACE':
        this.handleDeleteBackward();
        return true;
      case 'DELETE':
        this.handleDeleteForward();
        return true;
      case 'HOME': {
        const currentPos = this.selection.getPosition();
        if (this.wordWrap !== 'off' || this.foldingModel.hasCollapsedFolds()) {
          const viewPos = this.convertModelPositionToViewPosition(currentPos, 'right');
          const startOfViewLine = this.convertViewPositionToModelPosition(new Position(viewPos.lineNumber, 1));
          this.setSelection(new Selection(startOfViewLine.lineNumber, startOfViewLine.column, startOfViewLine.lineNumber, startOfViewLine.column));
        } else {
          this.setSelection(new Selection(currentPos.lineNumber, 1, currentPos.lineNumber, 1));
        }
        return true;
      }
      case 'END': {
        const currentPos = this.selection.getPosition();
        if (this.wordWrap !== 'off' || this.foldingModel.hasCollapsedFolds()) {
          const viewPos = this.convertModelPositionToViewPosition(currentPos, 'right');
          const viewLen = this.getViewLineLength(viewPos.lineNumber);
          const endOfViewLine = this.convertViewPositionToModelPosition(new Position(viewPos.lineNumber, viewLen + 1));
          this.setSelection(new Selection(endOfViewLine.lineNumber, endOfViewLine.column, endOfViewLine.lineNumber, endOfViewLine.column));
        } else {
          const endCol = this.buffer.getLineLength(currentPos.lineNumber) + 1;
          this.setSelection(new Selection(currentPos.lineNumber, endCol, currentPos.lineNumber, endCol));
        }
        return true;
      }
      case 'PGUP': {
        const visibleLines = Math.max(1, Math.floor(this.viewport.height / this.viewport.lineHeight));
        const currentPos = this.selection.getPosition();
        const targetLine = Math.max(1, currentPos.lineNumber - visibleLines);
        this.revealLine(targetLine, currentPos.column, true);
        return true;
      }
      case 'PGDN': {
        const visibleLines = Math.max(1, Math.floor(this.viewport.height / this.viewport.lineHeight));
        const currentPos = this.selection.getPosition();
        const targetLine = Math.min(this.buffer.getLineCount(), currentPos.lineNumber + visibleLines);
        this.revealLine(targetLine, currentPos.column, true);
        return true;
      }
      case 'ESC':
        this.blur();
        return true;
      default:
        return false;
    }
  }

  revealLine(
    lineNumber: number,
    column: number = 1,
    center: boolean = true,
    preserveSelection: boolean = false
  ): void {
    const totalLines = this.buffer.getLineCount();
    const clampedLine = Math.max(1, Math.min(lineNumber, totalLines));
    const lineLen = this.buffer.getLineLength(clampedLine);
    const clampedCol = Math.max(1, Math.min(column, lineLen + 1));

    if (this.foldingModel.expandLines([clampedLine])) {
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.indentGuides.flush();
      this.updateCanvasHeight();
    }

    if (this.hasPendingBackgroundWraps && this.wordWrap !== 'off') {
      if (this.ensureWrapsForRange(Math.max(1, clampedLine - 40), Math.min(totalLines, clampedLine + 40))) {
        this.updateCanvasHeight();
      }
    }

    const viewPos = this.convertModelPositionToViewPosition(new Position(clampedLine, clampedCol));
    const lineTop = (viewPos.lineNumber - 1) * this.viewport.lineHeight;
    let targetScrollTop = lineTop;
    if (center) {
      targetScrollTop = Math.max(0, lineTop - Math.floor(this.viewport.height / 2));
    } else {
      if (lineTop < this.scrollContainer.scrollTop) {
        targetScrollTop = lineTop;
      } else if (lineTop + this.viewport.lineHeight > this.scrollContainer.scrollTop + this.viewport.height) {
        targetScrollTop = lineTop + this.viewport.lineHeight - this.viewport.height;
      } else {
        targetScrollTop = this.scrollContainer.scrollTop;
      }
    }

    this.scrollContainer.scrollTop = targetScrollTop;
    this.viewport.scrollTop = targetScrollTop;

    if (!preserveSelection) {
      this.setSelection(new Selection(clampedLine, clampedCol, clampedLine, clampedCol));
    }
    this.render();
  }

  updateOptions(newOptions: Partial<IEditorOptions>): void {
    this.options = {
      ...this.options,
      ...newOptions,
      suggest: newOptions.suggest
        ? { ...(this.options.suggest ?? {}), ...newOptions.suggest }
        : this.options.suggest
    };
    if (newOptions.suggest !== undefined) {
      this.resolvedSuggestOptions = null;
      this.suggestController.refreshOptions();
    }
    if (newOptions.renderLineHighlight !== undefined) {
      this.setRenderLineHighlight(newOptions.renderLineHighlight);
    }
    if (newOptions.matchBrackets !== undefined) {
      this.matchBrackets = newOptions.matchBrackets;
    }
    if (newOptions.guides !== undefined) {
      this.indentGuides.setOptions(newOptions.guides);
    }
    if (newOptions.wordWrap !== undefined) {
      this.wordWrap = newOptions.wordWrap;
    }
    if (newOptions.wordWrapColumn !== undefined) {
      this.wordWrapColumn = newOptions.wordWrapColumn;
    }
    if (newOptions.wrappingIndent !== undefined) {
      this.wrappingIndent =
        typeof newOptions.wrappingIndent === 'string'
          ? wrappingIndentFromSetting(newOptions.wrappingIndent)
          : newOptions.wrappingIndent;
    }
    if (newOptions.wordBreak !== undefined) {
      this.wordBreak = newOptions.wordBreak;
    }
    const lineNumbersChanged = newOptions.lineNumbers !== undefined && newOptions.lineNumbers !== this.lineNumbers;
    if (lineNumbersChanged) {
      this.lineNumbers = newOptions.lineNumbers!;
    }
    if (
      newOptions.tabSize !== undefined ||
      newOptions.indentSize !== undefined ||
      newOptions.detectIndentation !== undefined
    ) {
      this.resolveIndentationOptions();
      this.maxLineWidth = this.computeMaxLineWidth();
      this.updateCanvasHeight();
    }
    if (
      newOptions.wordWrap !== undefined ||
      newOptions.wordWrapColumn !== undefined ||
      newOptions.wrappingIndent !== undefined ||
      newOptions.wordBreak !== undefined ||
      lineNumbersChanged
    ) {
      if (lineNumbersChanged) {
        this.updateCanvasHeight();
      }
      if (this.isViewportWrapping()) {
        this.scrollContainer.scrollLeft = 0;
        this.viewport.scrollLeft = 0;
      }
      this.recomputeWraps();
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.layout();
      this.render();
      return;
    }
    if (newOptions.fontFamily || newOptions.fontSize || newOptions.lineHeight) {
      this.metrics = FontMetrics.measure(
        this.options.fontFamily ?? getEditorSettingDefault<string>('editor.fontFamily'),
        this.options.fontSize ?? getEditorSettingDefault<number>('editor.fontSize'),
        this.options.lineHeight
      );
      this.viewport.lineHeight = this.metrics.lineHeight;
      this.viewport.charWidth = this.metrics.charWidth;
      this.viewport.spaceWidth = this.metrics.spaceWidth;
      this.rootElement.style.fontSize = `${this.metrics.fontSize}px`;
      this.recomputeWraps();
      this.layout();
      this.linesCollection.refresh(this.viewLineDataProvider);
      this.render();
      const pos = this.selection.getPosition();
      const viewPos = this.convertModelPositionToViewPosition(pos);
      const viewLineContent = this.getViewLineContent(viewPos.lineNumber);
      const pixelLeft = this.getPixelOffsetForViewPosition(viewPos);
      this.cursor.updatePosition(viewPos, viewLineContent, pixelLeft);
      this.inputController.updatePosition(viewPos, viewLineContent, pixelLeft);
      this.suggestController.refreshOptions();
      return;
    }
    if (newOptions.folding !== undefined && newOptions.folding !== this.foldingEnabled) {
      this.foldingEnabled = newOptions.folding;
      this.updateFoldingRanges();
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.indentGuides.flush();
      this.updateCanvasHeight();
      this.render();
      return;
    }
    if (
      newOptions.matchBrackets !== undefined ||
      newOptions.guides !== undefined ||
      newOptions.tabSize !== undefined ||
      newOptions.indentSize !== undefined ||
      newOptions.detectIndentation !== undefined ||
      newOptions.folding !== undefined
    ) {
      this.render();
    }
  }

  layout(): void {
    const rect = this.rootElement.getBoundingClientRect();
    const width = rect.width || this.rootElement.clientWidth || 800;
    const height = rect.height || this.rootElement.clientHeight || 600;
    const oldWrappingCol = this.computeWrappingColumn();
    this.viewport.setDimensions(width, height);
    if (this.wordWrap === 'on' || this.wordWrap === 'bounded') {
      const newWrappingCol = this.computeWrappingColumn();
      if (newWrappingCol !== oldWrappingCol) {
        this.recomputeWraps();
        this.applyFoldsToPrefixSum();
        this.linesCollection.flush();
        this.gutter.flush();
      }
    }
    this.updateCanvasHeight();
    const isWrapping = this.isViewportWrapping();
    const highlightWidth = isWrapping ? this.viewport.width : Math.max(this.maxLineWidth, this.viewport.width);
    this.lineHighlight?.updateWidth(highlightWidth);
    this.updateLineHighlightOverlay();
  }

  private computeMaxLineWidth(): number {
    const totalLines = this.buffer.getLineCount();
    let maxWidth = 0;
    const limit = Math.min(totalLines, 500);
    for (let i = 1; i <= limit; i++) {
      const lineContent = this.buffer.getLineContent(i);
      const width = this.viewport.getColumnLeft(lineContent.length + 1, lineContent);
      if (width > maxWidth) maxWidth = width;
    }
    return maxWidth;
  }

  private updateCanvasHeight(): void {
    const totalViewLines = this.getTotalViewLines();
    const totalHeight = this.viewport.getTotalHeight(totalViewLines) + this.viewport.topPadding;
    this.canvas.style.minHeight = '100%';
    this.canvas.style.height = `${totalHeight}px`;

    const newGutterWidth = this.viewport.computeGutterWidth(
      this.buffer.getLineCount(),
      this.lineNumbers !== 'off'
    );
    if (newGutterWidth !== this.viewport.gutterWidth) {
      this.viewport.gutterWidth = newGutterWidth;
      this.gutter.container.style.width = `${newGutterWidth}px`;
      this.linesContent.style.left = `${newGutterWidth}px`;
    }

    const isWrapping = this.isViewportWrapping();
    const totalWidth = isWrapping
      ? this.viewport.viewportWidth
      : Math.max(
          this.viewport.viewportWidth,
          this.viewport.gutterWidth + this.maxLineWidth + 100
        );

    this.canvas.style.minWidth = isWrapping ? '0px' : '100%';
    this.canvas.style.width = isWrapping ? '100%' : `${totalWidth}px`;
    this.canvas.style.maxWidth = isWrapping ? '100%' : 'none';

    // Lock horizontal scrolling when viewport wrapping is active (matches VS Code / Monaco behavior)
    if (isWrapping) {
      this.scrollContainer.style.overflowX = 'hidden';
      if (this.scrollContainer.scrollLeft !== 0) {
        this.scrollContainer.scrollLeft = 0;
      }
      this.viewport.scrollLeft = 0;
      this.rootElement.classList.add('word-wrap');
    } else {
      this.scrollContainer.style.overflowX = 'auto';
      this.rootElement.classList.remove('word-wrap');
    }

    // Canvas size drives the native scroll size; keep the overlay in sync.
    // (layout() funnels dimension changes through here.)
    this.scrollbar?.update();
  }

  render(scrollOnly: boolean = false): void {
    let totalViewLines = this.getTotalViewLines();
    let visible = this.viewport.getVisibleLines(totalViewLines);

    let wrapsChanged = false;
    if (this.hasPendingBackgroundWraps && this.wordWrap !== 'off') {
      const wrapStart = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
      const wrapEnd = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
      if (this.ensureWrapsForRange(wrapStart - 20, wrapEnd + 40)) {
        wrapsChanged = true;
        totalViewLines = this.getTotalViewLines();
        visible = this.viewport.getVisibleLines(totalViewLines);
        this.updateCanvasHeight();
      }
    }

    // Lazily query syntax tokens only for the visible model line range (+ overscan)
    const provider = this.linesCollection.getTokensProvider();
    if (provider && typeof provider.prepareViewport === 'function') {
      const startModel = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
      const endModel = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
      provider.prepareViewport(startModel, endModel);
    }

    // Track dynamic max line width from visible lines (mirroring Monaco viewLines._ensureMaxLineWidth)
    if (this.wordWrap === 'off') {
      let widthChanged = false;
      const hasFolds = this.foldingModel.hasCollapsedFolds();
      for (let i = visible.startLineNumber; i <= visible.endLineNumber; i++) {
        const lineContent = hasFolds ? this.getViewLineContent(i) : this.buffer.getLineContent(i);
        const lineWidth = this.viewport.getColumnLeft(lineContent.length + 1, lineContent);
        if (lineWidth > this.maxLineWidth) {
          this.maxLineWidth = lineWidth;
          widthChanged = true;
        }
      }
      if (widthChanged) {
        this.updateCanvasHeight();
      }
    }

    this.linesCollection.update(visible.startLineNumber, visible.endLineNumber, this.viewLineDataProvider);

    const pos = this.selection.getPosition();
    const viewPos = this.convertModelPositionToViewPosition(pos);
    const highlightRange = this.getActiveLineHighlightRange(pos, viewPos);

    this.updateGutter(visible.startLineNumber, visible.endLineNumber, highlightRange, pos.lineNumber);

    this.updateIndentGuides(visible.startLineNumber, visible.endLineNumber);

    const startModelLine = this.getViewLineLocation(visible.startLineNumber).modelLineNumber;
    const endModelLine = this.getViewLineLocation(visible.endLineNumber).modelLineNumber;
    this.updateOccurrences();
    const decorationMapper = {
      isLineHidden: (modelLineNumber: number) => this.foldingModel.isLineHidden(modelLineNumber),
      getViewLinesForModelLine: (modelLineNumber: number) => {
        if (this.wordWrap === 'off' && !this.foldingModel.hasCollapsedFolds()) {
          return { startViewLine: modelLineNumber, endViewLine: modelLineNumber };
        }
        const idx = Math.max(0, Math.min(modelLineNumber - 1, this.prefixSumComputer.getCount() - 1));
        const startViewLine = this.prefixSumComputer.getViewLineNumber(modelLineNumber, 0);
        const count =
          this.prefixSumComputer.getPrefixSum(idx) -
          (idx > 0 ? this.prefixSumComputer.getPrefixSum(idx - 1) : 0);
        const endViewLine = startViewLine + Math.max(0, count - 1);
        return { startViewLine, endViewLine };
      },
      convertModelPositionToViewPosition: (
        modelLineNumber: number,
        column: number,
        affinity: 'left' | 'right' = 'right'
      ) => {
        const vp = this.convertModelPositionToViewPosition(new Position(modelLineNumber, column), affinity);
        return { viewLineNumber: vp.lineNumber, viewColumn: vp.column };
      },
      getViewLineContent: (viewLineNumber: number) => this.getViewLineContent(viewLineNumber)
    };
    this.viewDecorations.render(startModelLine, endModelLine, this.buffer, decorationMapper);
    // Occurrence elements live in document coordinates inside the scrolling
    // content, so they only need repainting when the set (or line mapping)
    // changed — not on every scroll frame.
    if (this.occurrenceLayerDirty || !scrollOnly) {
      this.occurrenceDecorations.render(startModelLine, endModelLine, this.buffer, decorationMapper);
      this.occurrenceLayerDirty = false;
    }

    if (scrollOnly && !wrapsChanged) {
      return;
    }

    const viewLineContent = this.getViewLineContent(viewPos.lineNumber);
    const pixelLeft = this.getPixelOffsetForViewPosition(viewPos);

    const viewSelection = this.convertModelRangeToViewRange(this.selection);
    this.selectionOverlay.update(
      viewSelection,
      this.viewLineDataProvider,
      (line, col) => this.linesCollection.getHorizontalOffset(line, col)
    );

    this.cursor.updatePosition(viewPos, viewLineContent, pixelLeft);
    this.inputController.updatePosition(viewPos, viewLineContent, pixelLeft);
    this.syncInputContext(false);
    this.lineHighlight.update(
      highlightRange.activeViewLine,
      this.selection.isEmpty(),
      this.isFocused,
      highlightRange.firstViewLine,
      highlightRange.lastViewLine
    );
    const isWrapping = this.isViewportWrapping();
    const highlightWidth = isWrapping ? this.viewport.width : Math.max(this.maxLineWidth, this.viewport.width);
    this.lineHighlight.updateWidth(highlightWidth);
    this.updateBracketMatch();
  }

  private bindEvents(): void {
    // Scroll handling (virtualization trigger, rAF-coalesced)
    this.scrollContainer.addEventListener('scroll', () => {
      this.viewport.scrollTop = this.scrollContainer.scrollTop;
      if (this.isViewportWrapping()) {
        if (this.scrollContainer.scrollLeft !== 0) {
          this.scrollContainer.scrollLeft = 0;
        }
        this.viewport.scrollLeft = 0;
      } else {
        this.viewport.scrollLeft = this.scrollContainer.scrollLeft;
      }
      this.scrollbar.update();
      if (typeof requestAnimationFrame === 'function') {
        if (this.scrollRafId === null) {
          this.scrollRafId = requestAnimationFrame(() => {
            this.scrollRafId = null;
            this.render(true);
            this.touchSelectionController?.scheduleUiUpdate();
            this.suggestController.onDidScroll();
          });
        }
      } else {
        this.render(true);
        this.touchSelectionController?.scheduleUiUpdate();
        this.suggestController.onDidScroll();
      }
    });

    // Pointer events for desktop click & selection drag
    const getPosFromEvent = (clientX: number, clientY: number): Position => {
      return this.getTargetAtClientPoint(clientX, clientY).position;
    };

    // Mouse click & drag
    this.rootElement.addEventListener('mousedown', (e: MouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target?.closest?.('.selection-handle, .mythic-floating-toolbar, #floating-toolbar, .mythic-fold-control, .mythic-suggest-widget, .mythic-suggest-details, .mythic-find-widget')) {
        return;
      }
      e.preventDefault?.();
      this.isPointerDown = true;
      this.didDragPointer = false;
      const pos = getPosFromEvent(e.clientX, e.clientY);
      this.selectionAnchor = pos;
      this.setSelection(new Selection(pos.lineNumber, pos.column, pos.lineNumber, pos.column));
      this.suggestController.onDidChangeSelection(this.selection, 'pointer');
      this.inputController.focus();
    });

    window.addEventListener('mousemove', (e: MouseEvent) => {
      if (!this.isPointerDown) return;
      const currentPos = getPosFromEvent(e.clientX, e.clientY);
      if (!currentPos.equals(this.selectionAnchor)) {
        this.didDragPointer = true;
      }
      this.setSelection(
        new Selection(
          this.selectionAnchor.lineNumber,
          this.selectionAnchor.column,
          currentPos.lineNumber,
          currentPos.column
        )
      );
    });

    window.addEventListener('mouseup', () => {
      this.isPointerDown = false;
    });

    this.rootElement.addEventListener('click', (e: MouseEvent) => {
      if (this.didDragPointer) {
        this.didDragPointer = false;
        this.inputController.focus();
        return;
      }
      const target = e.target as HTMLElement;
      if (target?.closest?.('.selection-handle, .mythic-floating-toolbar, #floating-toolbar, .mythic-fold-control, .mythic-suggest-widget, .mythic-suggest-details, .mythic-find-widget')) {
        return;
      }
      if (target?.closest?.('.mythic-inline-folded')) {
        const pos = getPosFromEvent(e.clientX, e.clientY);
        this.unfoldAt(pos.lineNumber);
        this.inputController.focus();
        return;
      }
      this.editStack.pushStackElement();
      const pos = getPosFromEvent(e.clientX, e.clientY);
      this.setSelection(new Selection(pos.lineNumber, pos.column, pos.lineNumber, pos.column));
      this.suggestController.onDidChangeSelection(this.selection, 'pointer');
      this.inputController.focus();
    });

    this.inputController.textArea.addEventListener('focus', () => {
      this.isFocused = true;
      this.updateLineHighlightState();
    });

    this.inputController.textArea.addEventListener('blur', () => {
      this.isFocused = false;
      this.updateLineHighlightState();
      this.suggestController.onDidBlur();
    });
  }

  // --- Public Line Numbers API (VS Code Port) ---
  getLineNumbers(): LineNumbersMode {
    return this.lineNumbers;
  }

  setLineNumbers(mode: LineNumbersMode): void {
    this.updateOptions({ lineNumbers: mode });
  }

  private formatViewLineNumber(viewLine: number, activeModelLine: number): string {
    const loc = this.getViewLineLocation(viewLine);
    if (loc.outputLineIndex !== 0) {
      return '';
    }
    const modelLine = loc.modelLineNumber;
    if (this.lineNumbers === 'off') {
      return '';
    }
    if (typeof this.lineNumbers === 'function') {
      return this.lineNumbers(modelLine);
    }
    if (this.lineNumbers === 'relative') {
      const diff = Math.abs(activeModelLine - modelLine);
      return diff === 0 ? String(modelLine) : String(diff);
    }
    if (this.lineNumbers === 'interval') {
      if (modelLine === activeModelLine || modelLine % 10 === 0 || modelLine === this.buffer.getLineCount()) {
        return String(modelLine);
      }
      return '';
    }
    return String(modelLine);
  }

  private updateGutter(
    startLineNumber: number,
    endLineNumber: number,
    activeViewRange: number | { firstViewLine: number; lastViewLine: number },
    activeModelLine: number
  ): void {
    const showLineNumbers = this.lineNumbers !== 'off';
    const isRelative = this.lineNumbers === 'relative';
    const gutterActiveRange =
      typeof activeViewRange === 'number'
        ? activeViewRange
        : { startLineNumber: activeViewRange.firstViewLine, endLineNumber: activeViewRange.lastViewLine };
    this.gutter.update(
      startLineNumber,
      endLineNumber,
      this.shouldRenderGutterHighlight() ? gutterActiveRange : undefined,
      showLineNumbers ? (viewLine: number) => this.formatViewLineNumber(viewLine, activeModelLine) : undefined,
      this.foldingEnabled
        ? (viewLine: number) => {
            const loc = this.getViewLineLocation(viewLine);
            return loc.outputLineIndex === 0 ? this.foldingModel.getFoldState(loc.modelLineNumber) : 'none';
          }
        : undefined,
      this.foldingEnabled
        ? (viewLine: number) => {
            const loc = this.getViewLineLocation(viewLine);
            this.toggleFold(loc.modelLineNumber);
          }
        : undefined,
      showLineNumbers,
      isRelative
    );
  }

  // --- Public Current Line Highlight API (VS Code Port) ---
  getRenderLineHighlight(): LineHighlightMode {
    return this.lineHighlight.getMode();
  }

  setRenderLineHighlight(mode: LineHighlightMode): void {
    this.options.renderLineHighlight = mode;
    this.lineHighlight.setMode(mode);
    const pos = this.selection.getPosition();
    const viewPos = this.convertModelPositionToViewPosition(pos);
    const highlightRange = this.updateLineHighlightOverlay(pos, viewPos);
    const visible = this.viewport.getVisibleLines(this.getTotalViewLines());
    this.updateGutter(visible.startLineNumber, visible.endLineNumber, highlightRange, pos.lineNumber);
  }

  getLineHighlight(): ViewCurrentLineHighlight {
    return this.lineHighlight;
  }

  // --- Public Indent Guides API (VS Code Port) ---
  getIndentGuides(): ViewIndentGuides {
    return this.indentGuides;
  }

  setGuides(guides: IGuidesOptions): void {
    this.options.guides = { ...this.options.guides, ...guides };
    this.indentGuides.setOptions(guides);
    this.updateIndentGuides();
  }

  getTabSize(): number {
    return this.tabSize;
  }

  getIndentSize(): number {
    return this.indentSize;
  }

  private resolveIndentationOptions(): void {
    const registry = LanguageConfigurationRegistry.getInstance();
    const langConfig = registry.getLanguageConfiguration(this.languageId);
    const defaultTabSize =
      this.options.tabSize ?? langConfig.indentation?.tabSize ?? getEditorSettingDefault<number>('editor.tabSize');
    this.offSide = Boolean(langConfig.foldingRules?.offSide);
    this.foldingMarkers = langConfig.foldingRules?.markers;

    if (
      this.options.detectIndentation !== false &&
      this.options.tabSize === undefined &&
      this.options.indentSize === undefined
    ) {
      const guessed = guessIndentation(this.buffer, defaultTabSize, true);
      this.tabSize = Math.max(1, guessed.tabSize);
    } else {
      this.tabSize = Math.max(1, defaultTabSize);
    }

    this.indentSize = Math.max(1, this.options.indentSize ?? this.tabSize);
    this.viewport.tabSize = this.tabSize;
    this.rootElement.style.setProperty?.('--mythic-tab-size', String(this.tabSize));
  }

  private updateIndentGuides(startLineNumber?: number, endLineNumber?: number): void {
    const useViewAdapter = this.wordWrap !== 'off' || this.foldingModel.hasCollapsedFolds();
    const totalLines = this.getTotalViewLines();
    const visible = (startLineNumber !== undefined && endLineNumber !== undefined)
      ? { startLineNumber, endLineNumber }
      : this.viewport.getVisibleLines(totalLines);
    const pos = this.selection.getPosition();
    const activeViewLine = useViewAdapter
      ? this.convertModelPositionToViewPosition(pos).lineNumber
      : pos.lineNumber;
    const guideBuffer = useViewAdapter
      ? ({
          getLineCount: () => totalLines,
          getLineContent: (viewLine: number) => this.getViewLineContent(viewLine)
        } as unknown as ITextBuffer)
      : this.buffer;
    const isWrapping = this.isViewportWrapping();
    const scrollWidth = isWrapping ? this.viewport.width : Math.max(this.maxLineWidth, this.viewport.width);
    this.indentGuides.update(
      visible.startLineNumber,
      visible.endLineNumber,
      guideBuffer,
      activeViewLine,
      {
        tabSize: this.tabSize,
        indentSize: this.indentSize,
        offSide: this.offSide
      },
      scrollWidth
    );
  }

  // --- Public Bracket Match API (VS Code Port) ---
  getBracketMatch(): ViewBracketMatch {
    return this.bracketMatch;
  }

  setMatchBrackets(mode: 'always' | 'near' | 'never' | boolean): void {
    this.matchBrackets = mode;
    this.options.matchBrackets = mode;
    this.updateBracketMatch();
  }

  getMatchBrackets(): 'always' | 'near' | 'never' | boolean {
    return this.matchBrackets;
  }

  matchBracket(position?: Position): BracketMatch | null {
    const pos = position ?? this.selection.getPosition();
    const brackets = LanguageConfigurationRegistry.getInstance().getBrackets(this.languageId);
    const tokensProvider = this.getBracketSearchTokenProvider();

    // 1. Direct bracket match (when cursor is on or adjacent to bracket)
    let match = BracketMatching.matchBracket(
      this.buffer,
      pos,
      brackets,
      tokensProvider
    );

    // 2. Enclosing brackets match (when cursor is inside a block, e.g. after pressing Enter between brackets)
    // Matches Monaco/VS Code: if (!brackets && this._matchBrackets === 'always')
    if (!match && (this.matchBrackets === 'always' || this.matchBrackets === true)) {
      match = BracketMatching.findEnclosingBrackets(
        this.buffer,
        pos,
        brackets,
        tokensProvider
      );
    }

    return match;
  }

  jumpToBracket(): boolean {
    const match = this.matchBracket();
    if (!match) {
      return false;
    }
    const pos = this.selection.getPosition();
    if (match.open.containsPosition(pos) || pos.isBefore(match.close.getStartPosition())) {
      this.setSelection(new Selection(match.close.startLineNumber, match.close.startColumn, match.close.startLineNumber, match.close.startColumn));
      this.revealLine(match.close.startLineNumber, match.close.startColumn, true);
      return true;
    } else {
      this.setSelection(new Selection(match.open.startLineNumber, match.open.startColumn, match.open.startLineNumber, match.open.startColumn));
      this.revealLine(match.open.startLineNumber, match.open.startColumn, true);
      return true;
    }
  }

  private updateBracketMatch(): void {
    if (this.matchBrackets === 'never' || this.matchBrackets === false || !this.selection.isEmpty() || !this.isFocused) {
      this.bracketMatch.clear();
      return;
    }

    const match = this.matchBracket();
    if (!match) {
      this.bracketMatch.clear();
      return;
    }

    if (this.wordWrap !== 'off' || this.foldingModel.hasCollapsedFolds()) {
      const viewOpen = this.convertModelRangeToViewRange(match.open);
      const viewClose = this.convertModelRangeToViewRange(match.close);
      const viewMatch: BracketMatch = { open: viewOpen, close: viewClose };
      this.bracketMatch.update(
        viewMatch,
        this.viewLineDataProvider as any,
        (line, col) => this.linesCollection.getHorizontalOffset(line, col)
      );
    } else {
      this.bracketMatch.update(
        match,
        this.buffer,
        (line, col) => this.linesCollection.getHorizontalOffset(line, col)
      );
    }
  }

  // --- Public Undo / Redo API (Monaco Port) ---
  undo(): boolean {
    this.suggestController.cancelSuggest();
    this.suggestController.snippetSession.cancel();
    const prevLineCount = this.buffer.getLineCount();
    const prevSingleLine = this.selection.isEmpty() ? this.selection.positionLineNumber : -1;
    const beforeSelection = this.editStack.undo(this.buffer);
    if (!beforeSelection) {
      return false;
    }
    this.applySelectionState(beforeSelection);
    const currLineCount = this.buffer.getLineCount();
    const singleLineEdit =
      prevLineCount === currLineCount &&
      prevSingleLine !== -1 &&
      beforeSelection.isEmpty() &&
      beforeSelection.positionLineNumber === prevSingleLine;
    this.refreshLines(
      singleLineEdit
        ? { startModelLine: prevSingleLine, prevLineCount, endModelLineAfter: prevSingleLine }
        : undefined
    );
    if (this.foldingModel.expandLines([beforeSelection.positionLineNumber])) {
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.indentGuides.flush();
    }
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    return true;
  }

  redo(): boolean {
    this.suggestController.cancelSuggest();
    this.suggestController.snippetSession.cancel();
    const prevLineCount = this.buffer.getLineCount();
    const prevSingleLine = this.selection.isEmpty() ? this.selection.positionLineNumber : -1;
    const afterSelection = this.editStack.redo(this.buffer);
    if (!afterSelection) {
      return false;
    }
    this.applySelectionState(afterSelection);
    const currLineCount = this.buffer.getLineCount();
    const singleLineEdit =
      prevLineCount === currLineCount &&
      prevSingleLine !== -1 &&
      afterSelection.isEmpty() &&
      afterSelection.positionLineNumber === prevSingleLine;
    this.refreshLines(
      singleLineEdit
        ? { startModelLine: prevSingleLine, prevLineCount, endModelLineAfter: prevSingleLine }
        : undefined
    );
    if (this.foldingModel.expandLines([afterSelection.positionLineNumber])) {
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.indentGuides.flush();
    }
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    return true;
  }

  canUndo(): boolean {
    return this.editStack.canUndo();
  }

  canRedo(): boolean {
    return this.editStack.canRedo();
  }

  // --- Input Handlers ---
  private handleType(text: string): void {
    this.suggestController.onWillType(text);
    const beforeSelection = this.selection;
    const prevLineCount = this.buffer.getLineCount();
    const prevDocLength = this.buffer.getLength();
    const startModelLine = Math.min(beforeSelection.selectionStartLineNumber, beforeSelection.positionLineNumber);
    let endModelLineAfter = startModelLine;
    let treeEdit: ITreeSitterEdit | undefined;
    let editOffset = 0;
    let editOldLen = 0;
    let editNewLen = 0;

    if (!this.selection.isEmpty()) {
      const selStart = this.selection.getStartPosition();
      const selEnd = this.selection.getEndPosition();

      // Monaco Surround Selection Operation: wrap selection with matching pair
      if (text.length === 1) {
        const selectedText = this.buffer.getValueInRange(this.selection);
        const closeChar = AutoClosingPairs.shouldSurround(text, selectedText);
        if (closeChar) {
          const startOffset = this.buffer.getOffsetAt(selStart);
          const surrounded = text + selectedText + closeChar;
          this.buffer.applyEdit(this.selection, surrounded);
          const insertedLen = this.buffer.getLength() - prevDocLength + selectedText.length;
          const startPos = this.buffer.getPositionAt(startOffset + text.length);
          const endPos = this.buffer.getPositionAt(startOffset + text.length + selectedText.length);
          const editEndPos = this.buffer.getPositionAt(startOffset + insertedLen);
          const newSelection = new Selection(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
          endModelLineAfter = endPos.lineNumber;
          treeEdit = {
            startIndex: startOffset,
            oldEndIndex: startOffset + selectedText.length,
            newEndIndex: startOffset + insertedLen,
            startPosition: { row: selStart.lineNumber - 1, column: selStart.column - 1 },
            oldEndPosition: { row: selEnd.lineNumber - 1, column: selEnd.column - 1 },
            newEndPosition: { row: editEndPos.lineNumber - 1, column: editEndPos.column - 1 }
          };
          this.applySelectionState(newSelection);
          this.editStack.pushStackElement();
          this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(startOffset, selectedText, startOffset, surrounded));
          this.editStack.pushStackElement();
          this.refreshLines({ startModelLine, prevLineCount, endModelLineAfter, treeEdits: treeEdit });
          this.updateCanvasHeight();
          this.render();
          this.options.onDidChangeContent?.(this.buffer);
          this.suggestController.onDidBufferEdit(startOffset, selectedText.length, insertedLen, 'type');
          this.suggestController.onDidType(text);
          return;
        }
      }

      // Replace active selection
      const selectedText = this.buffer.getValueInRange(this.selection);
      const startOffset = this.buffer.getOffsetAt(selStart);
      this.buffer.applyEdit(this.selection, text);
      const insertedLen = this.buffer.getLength() - prevDocLength + selectedText.length;
      editOffset = startOffset;
      editOldLen = selectedText.length;
      editNewLen = insertedLen;
      const newPos = this.buffer.getPositionAt(startOffset + insertedLen);
      const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
      endModelLineAfter = newPos.lineNumber;
      treeEdit = {
        startIndex: startOffset,
        oldEndIndex: startOffset + selectedText.length,
        newEndIndex: startOffset + insertedLen,
        startPosition: { row: selStart.lineNumber - 1, column: selStart.column - 1 },
        oldEndPosition: { row: selEnd.lineNumber - 1, column: selEnd.column - 1 },
        newEndPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 }
      };
      this.applySelectionState(newSelection);
      this.editStack.pushStackElement();
      this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(startOffset, selectedText, startOffset, text));
    } else {
      const pos = this.selection.getPosition();
      const lineContent = this.buffer.getLineContent(pos.lineNumber);
      const charBefore = pos.column > 1 ? lineContent.charAt(pos.column - 2) : '';
      const charAfter = pos.column <= lineContent.length ? lineContent.charAt(pos.column - 1) : '';

      // Monaco Auto Closing Overtype Operation: skip over matching close character
      if (text.length === 1 && AutoClosingPairs.isOvertype(text, charAfter, charBefore)) {
        this.editStack.pushStackElement();
        this.setSelection(new Selection(pos.lineNumber, pos.column + 1, pos.lineNumber, pos.column + 1), 'edit');
        this.suggestController.onDidType(text);
        return;
      }

      // Monaco Auto Closing Open Char Operation: insert open + close and position cursor inside
      if (text.length === 1) {
        const closeChar = AutoClosingPairs.shouldAutoClose(text, charBefore, charAfter);
        if (closeChar) {
          const offset = this.buffer.getOffsetAt(pos);
          const insertText = text + closeChar;
          this.buffer.insert(offset, insertText);
          const newPos = this.buffer.getPositionAt(offset + text.length);
          const editEndPos = this.buffer.getPositionAt(offset + insertText.length);
          const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
          endModelLineAfter = newPos.lineNumber;
          treeEdit = {
            startIndex: offset,
            oldEndIndex: offset,
            newEndIndex: offset + insertText.length,
            startPosition: { row: pos.lineNumber - 1, column: pos.column - 1 },
            oldEndPosition: { row: pos.lineNumber - 1, column: pos.column - 1 },
            newEndPosition: { row: editEndPos.lineNumber - 1, column: editEndPos.column - 1 }
          };
          this.applySelectionState(newSelection);
          this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(offset, '', offset, insertText));
          this.refreshLines({ startModelLine, prevLineCount, endModelLineAfter, treeEdits: treeEdit });
          this.updateCanvasHeight();
          this.render();
          this.options.onDidChangeContent?.(this.buffer);
          this.suggestController.onDidBufferEdit(offset, 0, insertText.length, 'type');
          this.suggestController.onDidType(text);
          return;
        }
      }

      // Normal insert
      const offset = this.buffer.getOffsetAt(pos);
      this.buffer.insert(offset, text);
      const insertedLen = this.buffer.getLength() - prevDocLength;
      editOffset = offset;
      editOldLen = 0;
      editNewLen = insertedLen;
      const newPos = this.buffer.getPositionAt(offset + insertedLen);
      const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
      endModelLineAfter = newPos.lineNumber;
      treeEdit = {
        startIndex: offset,
        oldEndIndex: offset,
        newEndIndex: offset + insertedLen,
        startPosition: { row: pos.lineNumber - 1, column: pos.column - 1 },
        oldEndPosition: { row: pos.lineNumber - 1, column: pos.column - 1 },
        newEndPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 }
      };
      this.applySelectionState(newSelection);
      this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(offset, '', offset, text));
    }
    this.refreshLines({ startModelLine, prevLineCount, endModelLineAfter, treeEdits: treeEdit });
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    this.suggestController.onDidBufferEdit(editOffset, editOldLen, editNewLen, 'type');
    this.suggestController.onDidType(text);
  }

  public handleDeleteBackward(): void {
    const beforeSelection = this.selection;
    const prevLineCount = this.buffer.getLineCount();
    let startModelLine = Math.min(beforeSelection.selectionStartLineNumber, beforeSelection.positionLineNumber);
    let endModelLineAfter = startModelLine;
    let treeEdit: ITreeSitterEdit | undefined;
    let editOffset = 0;
    let editOldLen = 0;

    if (!this.selection.isEmpty()) {
      const selStart = this.selection.getStartPosition();
      const selEnd = this.selection.getEndPosition();
      const startOffset = this.buffer.getOffsetAt(selStart);
      const selectedText = this.buffer.getValueInRange(this.selection);
      this.buffer.deleteRange(this.selection);
      editOffset = startOffset;
      editOldLen = selectedText.length;
      const newPos = this.buffer.getPositionAt(startOffset);
      const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
      startModelLine = newPos.lineNumber;
      endModelLineAfter = newPos.lineNumber;
      treeEdit = {
        startIndex: startOffset,
        oldEndIndex: startOffset + selectedText.length,
        newEndIndex: startOffset,
        startPosition: { row: selStart.lineNumber - 1, column: selStart.column - 1 },
        oldEndPosition: { row: selEnd.lineNumber - 1, column: selEnd.column - 1 },
        newEndPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 }
      };
      this.applySelectionState(newSelection);
      this.editStack.pushStackElement();
      this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(startOffset, selectedText, startOffset, ''));
    } else {
      const pos = this.selection.getPosition();
      const offset = this.buffer.getOffsetAt(pos);
      if (offset <= 0) {
        return;
      }

      const lineContent = this.buffer.getLineContent(pos.lineNumber);
      const charBefore = pos.column > 1 ? lineContent.charAt(pos.column - 2) : '';
      const charAfter = pos.column <= lineContent.length ? lineContent.charAt(pos.column - 1) : '';

      // Monaco Auto Closing Pair Delete: delete both brackets when cursor is between them
      if (AutoClosingPairs.shouldAutoDeletePair(charBefore, charAfter)) {
        const deletedText = charBefore + charAfter;
        this.buffer.delete(offset - 1, 2);
        const newPos = this.buffer.getPositionAt(offset - 1);
        const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
        startModelLine = newPos.lineNumber;
        endModelLineAfter = newPos.lineNumber;
        treeEdit = {
          startIndex: offset - 1,
          oldEndIndex: offset + 1,
          newEndIndex: offset - 1,
          startPosition: { row: pos.lineNumber - 1, column: pos.column - 2 },
          oldEndPosition: { row: pos.lineNumber - 1, column: pos.column },
          newEndPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 }
        };
        this.applySelectionState(newSelection);
        this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(offset - 1, deletedText, offset - 1, ''));
        this.refreshLines({ startModelLine, prevLineCount, endModelLineAfter, treeEdits: treeEdit });
        this.updateCanvasHeight();
        this.render();
        this.options.onDidChangeContent?.(this.buffer);
        this.suggestController.onDidBufferEdit(offset - 1, 2, 0, 'deleteLeft');
        return;
      }

      let deleteCount = 1;
      let deletedText = '';
      if (pos.column > 1) {
        const prevCol = CursorColumns.prevGraphemeBoundary(lineContent, pos.column);
        deleteCount = Math.max(1, pos.column - prevCol);
        const endCharIdx = pos.column - 1;
        deletedText = lineContent.substring(endCharIdx - deleteCount, endCharIdx);
      } else {
        // Deleting EOL across line boundary without copying whole document
        const prevLine = pos.lineNumber - 1;
        const prevLineLen = this.buffer.getLineLength(prevLine);
        deletedText = this.buffer.getValueInRange(new Range(prevLine, prevLineLen + 1, pos.lineNumber, 1));
        deleteCount = Math.max(1, deletedText.length);
      }
      const adjustedOffset = offset - deleteCount;
      editOffset = adjustedOffset;
      editOldLen = deleteCount;

      this.buffer.delete(adjustedOffset, deleteCount);
      const newPos = this.buffer.getPositionAt(adjustedOffset);
      const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
      startModelLine = newPos.lineNumber;
      endModelLineAfter = newPos.lineNumber;
      treeEdit = {
        startIndex: adjustedOffset,
        oldEndIndex: offset,
        newEndIndex: adjustedOffset,
        startPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 },
        oldEndPosition: { row: pos.lineNumber - 1, column: pos.column - 1 },
        newEndPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 }
      };
      this.applySelectionState(newSelection);
      this.editStack.pushEdit(beforeSelection, newSelection, new TextChange(adjustedOffset, deletedText, adjustedOffset, ''));
    }
    this.refreshLines({ startModelLine, prevLineCount, endModelLineAfter, treeEdits: treeEdit });
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    this.suggestController.onDidBufferEdit(editOffset, editOldLen, 0, 'deleteLeft');
  }

  private handleDeleteForward(): void {
    if (!this.selection.isEmpty()) {
      this.handleDeleteBackward();
      return;
    }

    const beforeSelection = this.selection;
    const pos = this.selection.getPosition();
    const offset = this.buffer.getOffsetAt(pos);
    if (offset >= this.buffer.getLength()) {
      return;
    }

    const prevLineCount = this.buffer.getLineCount();
    const lineContent = this.buffer.getLineContent(pos.lineNumber);
    let deleteCount = 1;
    let deletedText = '';
    if (pos.column <= lineContent.length) {
      const nextCol = CursorColumns.nextGraphemeBoundary(lineContent, pos.column);
      deleteCount = Math.max(1, nextCol - pos.column);
      deletedText = lineContent.substring(pos.column - 1, pos.column - 1 + deleteCount);
    } else {
      const nextLine = pos.lineNumber + 1;
      if (nextLine <= prevLineCount) {
        deletedText = this.buffer.getValueInRange(new Range(pos.lineNumber, pos.column, nextLine, 1));
        deleteCount = Math.max(1, deletedText.length);
      }
    }
    const oldEndPos = this.buffer.getPositionAt(offset + deleteCount);
    this.buffer.delete(offset, deleteCount);
    const treeEdit: ITreeSitterEdit = {
      startIndex: offset,
      oldEndIndex: offset + deleteCount,
      newEndIndex: offset,
      startPosition: { row: pos.lineNumber - 1, column: pos.column - 1 },
      oldEndPosition: { row: oldEndPos.lineNumber - 1, column: oldEndPos.column - 1 },
      newEndPosition: { row: pos.lineNumber - 1, column: pos.column - 1 }
    };
    this.editStack.pushEdit(beforeSelection, beforeSelection, new TextChange(offset, deletedText, offset, ''));

    this.refreshLines({
      startModelLine: pos.lineNumber,
      prevLineCount,
      endModelLineAfter: pos.lineNumber,
      treeEdits: treeEdit
    });
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    this.suggestController.onDidBufferEdit(offset, deleteCount, 0, 'other');
  }

  private handleEnter(): void {
    if (this.suggestController.handleEnter()) {
      return;
    }
    this.editStack.pushStackElement();
    const beforeSelection = this.selection;
    const prevLineCount = this.buffer.getLineCount();
    const startModelLine = Math.min(beforeSelection.selectionStartLineNumber, beforeSelection.positionLineNumber);
    const treeEdits: ITreeSitterEdit[] = [];

    // 1. If selection is not empty, delete the selected range first
    if (!this.selection.isEmpty()) {
      const selStart = this.selection.getStartPosition();
      const selEnd = this.selection.getEndPosition();
      const startOffset = this.buffer.getOffsetAt(selStart);
      const selectedText = this.buffer.getValueInRange(this.selection);
      this.buffer.deleteRange(this.selection);
      const newPos = this.buffer.getPositionAt(startOffset);
      treeEdits.push({
        startIndex: startOffset,
        oldEndIndex: startOffset + selectedText.length,
        newEndIndex: startOffset,
        startPosition: { row: selStart.lineNumber - 1, column: selStart.column - 1 },
        oldEndPosition: { row: selEnd.lineNumber - 1, column: selEnd.column - 1 },
        newEndPosition: { row: newPos.lineNumber - 1, column: newPos.column - 1 }
      });
      this.selection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
      this.editStack.pushEdit(beforeSelection, this.selection, new TextChange(startOffset, selectedText, startOffset, ''));
    }

    // 2. Query OnEnterSupport using current cursor line and language configuration
    const pos = this.selection.getPosition();
    const lineContent = this.buffer.getLineContent(pos.lineNumber);
    const beforeText = lineContent.substring(0, pos.column - 1);
    const afterText = lineContent.substring(pos.column - 1);
    const previousLineText = pos.lineNumber > 1 ? this.buffer.getLineContent(pos.lineNumber - 1) : undefined;

    const registry = LanguageConfigurationRegistry.getInstance();
    const config = registry.getLanguageConfiguration(this.languageId);

    const enterResult = OnEnterSupport.getEnterResult(beforeText, afterText, config, previousLineText);

    // 3. Apply the edit
    const baseOffset = this.buffer.getOffsetAt(pos);
    const deleteBefore = enterResult.deleteBeforeCount || 0;
    const deleteAfter = enterResult.deleteCount || 0;
    const editOffset = baseOffset - deleteBefore;
    const totalDeleteCount = deleteBefore + deleteAfter;

    let replacedText = '';
    const editStartPos = this.buffer.getPositionAt(editOffset);
    if (totalDeleteCount > 0) {
      const delEnd = this.buffer.getPositionAt(editOffset + totalDeleteCount);
      replacedText = this.buffer.getValueInRange(
        new Range(editStartPos.lineNumber, editStartPos.column, delEnd.lineNumber, delEnd.column)
      );
      this.buffer.delete(editOffset, totalDeleteCount);
      treeEdits.push({
        startIndex: editOffset,
        oldEndIndex: editOffset + totalDeleteCount,
        newEndIndex: editOffset,
        startPosition: { row: editStartPos.lineNumber - 1, column: editStartPos.column - 1 },
        oldEndPosition: { row: delEnd.lineNumber - 1, column: delEnd.column - 1 },
        newEndPosition: { row: editStartPos.lineNumber - 1, column: editStartPos.column - 1 }
      });
    }

    const beforeInsertLen = this.buffer.getLength();
    this.buffer.insert(editOffset, enterResult.textToInsert);
    const insertedLen = this.buffer.getLength() - beforeInsertLen;
    let insertEndLine = editStartPos.lineNumber;
    if (insertedLen > 0) {
      const insertEndPos = this.buffer.getPositionAt(editOffset + insertedLen);
      insertEndLine = insertEndPos.lineNumber;
      treeEdits.push({
        startIndex: editOffset,
        oldEndIndex: editOffset,
        newEndIndex: editOffset + insertedLen,
        startPosition: { row: editStartPos.lineNumber - 1, column: editStartPos.column - 1 },
        oldEndPosition: { row: editStartPos.lineNumber - 1, column: editStartPos.column - 1 },
        newEndPosition: { row: insertEndPos.lineNumber - 1, column: insertEndPos.column - 1 }
      });
    }

    // 4. Position cursor at the indented location
    const newCursorOffset = editOffset + enterResult.cursorOffset;
    const newPos = this.buffer.getPositionAt(newCursorOffset);
    const newSelection = new Selection(newPos.lineNumber, newPos.column, newPos.lineNumber, newPos.column);
    this.applySelectionState(newSelection);

    this.editStack.pushEdit(
      beforeSelection,
      newSelection,
      new TextChange(editOffset, replacedText, editOffset, enterResult.textToInsert)
    );
    this.editStack.pushStackElement();

    this.refreshLines({
      startModelLine,
      prevLineCount,
      endModelLineAfter: Math.max(newPos.lineNumber, insertEndLine),
      treeEdits
    });
    if (this.foldingModel.expandLines([newPos.lineNumber])) {
      this.applyFoldsToPrefixSum();
      this.linesCollection.flush();
      this.gutter.flush();
      this.indentGuides.flush();
    }
    this.updateCanvasHeight();
    this.render();
    this.findController?.onDidChangeBufferContent();
    this.options.onDidChangeContent?.(this.buffer);
    this.suggestController.onDidBufferEdit(editOffset, totalDeleteCount, insertedLen, 'other');
  }

  private handleArrow(direction: 'left' | 'right' | 'up' | 'down', expandSelection: boolean): void {
    this.editStack.pushStackElement();
    const cur = this.selection.getPosition();
    let nextLine = cur.lineNumber;
    let nextCol = cur.column;

    switch (direction) {
      case 'left':
        if (nextCol > 1) {
          const lineContent = this.buffer.getLineContent(nextLine);
          nextCol = CursorColumns.prevGraphemeBoundary(lineContent, nextCol);
        } else if (nextLine > 1) {
          let targetLine = nextLine - 1;
          while (targetLine > 1 && this.foldingModel.isLineHidden(targetLine)) {
            targetLine--;
          }
          if (!this.foldingModel.isLineHidden(targetLine)) {
            nextLine = targetLine;
            nextCol = this.buffer.getLineLength(nextLine) + 1;
          }
        }
        break;
      case 'right':
        if (nextCol <= this.buffer.getLineLength(nextLine)) {
          const lineContent = this.buffer.getLineContent(nextLine);
          nextCol = CursorColumns.nextGraphemeBoundary(lineContent, nextCol);
        } else if (nextLine < this.buffer.getLineCount()) {
          const lineCount = this.buffer.getLineCount();
          let targetLine = nextLine + 1;
          while (targetLine <= lineCount && this.foldingModel.isLineHidden(targetLine)) {
            targetLine++;
          }
          if (targetLine <= lineCount) {
            nextLine = targetLine;
            nextCol = 1;
          }
        }
        break;
      case 'up':
        if (this.wordWrap !== 'off' || this.foldingModel.hasCollapsedFolds()) {
          const viewPos = this.convertModelPositionToViewPosition(cur, 'right');
          if (viewPos.lineNumber > 1) {
            const targetViewLine = viewPos.lineNumber - 1;
            const targetModelPos = this.convertViewPositionToModelPosition(
              new Position(targetViewLine, viewPos.column)
            );
            nextLine = targetModelPos.lineNumber;
            nextCol = targetModelPos.column;
          }
        } else if (nextLine > 1) {
          const curLineContent = this.buffer.getLineContent(nextLine);
          const currentVisibleCol = CursorColumns.visibleColumnFromColumn(curLineContent, cur.column);
          nextLine--;
          const targetLineContent = this.buffer.getLineContent(nextLine);
          nextCol = CursorColumns.columnFromVisibleColumn(targetLineContent, currentVisibleCol);
        }
        break;
      case 'down':
        if (this.wordWrap !== 'off' || this.foldingModel.hasCollapsedFolds()) {
          const viewPos = this.convertModelPositionToViewPosition(cur, 'right');
          const totalViewLines = this.getTotalViewLines();
          if (viewPos.lineNumber < totalViewLines) {
            const targetViewLine = viewPos.lineNumber + 1;
            const targetModelPos = this.convertViewPositionToModelPosition(
              new Position(targetViewLine, viewPos.column)
            );
            nextLine = targetModelPos.lineNumber;
            nextCol = targetModelPos.column;
          }
        } else if (nextLine < this.buffer.getLineCount()) {
          const curLineContent = this.buffer.getLineContent(nextLine);
          const currentVisibleCol = CursorColumns.visibleColumnFromColumn(curLineContent, cur.column);
          nextLine++;
          const targetLineContent = this.buffer.getLineContent(nextLine);
          nextCol = CursorColumns.columnFromVisibleColumn(targetLineContent, currentVisibleCol);
        }
        break;
    }

    const targetPos = new Position(nextLine, nextCol);
    if (expandSelection) {
      this.setSelection(
        new Selection(
          this.selection.selectionStartLineNumber,
          this.selection.selectionStartColumn,
          targetPos.lineNumber,
          targetPos.column
        )
      );
    } else {
      this.setSelection(new Selection(targetPos.lineNumber, targetPos.column, targetPos.lineNumber, targetPos.column));
    }
    this.suggestController.onDidChangeSelection(this.selection, 'keyboard');
  }
}
