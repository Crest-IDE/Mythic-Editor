/**
 * Mythic Editor - Tree-sitter Syntax Highlighter
 *
 * Official web-tree-sitter WebAssembly integration for Mythic's ITextBuffer
 * and RenderedLinesCollection tokenization engine. Pure SCM Query-driven
 * syntax highlighting (Helix / Neovim standard).
 */

import Parser from 'web-tree-sitter';
import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { Range } from '../core/model/Range';
import { ILineToken, ILineTokensProvider } from '../view/RenderedLinesCollection';

export interface ITreeSitterInitOptions {
  locateFile?: (scriptName: string, scriptDirectory?: string) => string;
}

export interface ITreeSitterEdit {
  startIndex: number;
  oldEndIndex: number;
  newEndIndex: number;
  startPosition: { row: number; column: number };
  oldEndPosition: { row: number; column: number };
  newEndPosition: { row: number; column: number };
}

function getBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location && window.location.href) {
    const href = window.location.href;
    const idx = href.lastIndexOf('/');
    if (idx !== -1) {
      return href.substring(0, idx + 1);
    }
  }
  return './';
}

/**
 * Universal binary asset loader:
 * Works in Browser (HTTP 200), Node/Vitest (fs), and Android WebView (file:/// via XMLHttpRequest with status 0).
 */
async function fetchBinaryAsset(url: string): Promise<Uint8Array> {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  if (isNode) {
    try {
      const fsModuleName = 'fs';
      const fs = await import(/* @vite-ignore */ fsModuleName);
      const clean = url.replace(/^\.\//, '');
      const candidates = [url, `./public/${clean}`, clean];
      for (const cand of candidates) {
        if (fs.existsSync(cand)) {
          const buffer = fs.readFileSync(cand);
          return new Uint8Array(buffer);
        }
      }
    } catch {
      // Fall through
    }
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    return new Promise<Uint8Array>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.onload = () => {
        if (xhr.status === 200 || (xhr.status === 0 && xhr.response)) {
          resolve(new Uint8Array(xhr.response));
        } else {
          reject(new Error(`XHR failed for ${url} (status: ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error(`XHR network error for ${url}`));
      xhr.send(null);
    });
  }

  const res = await fetch(url);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Universal text asset loader (for SCM queries):
 * Works in Browser, Node/Vitest, and Android WebView (file:/// via XMLHttpRequest with status 0).
 */
async function fetchTextAsset(url: string): Promise<string> {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  if (isNode) {
    try {
      const fsModuleName = 'fs';
      const fs = await import(/* @vite-ignore */ fsModuleName);
      const clean = url.replace(/^\.\//, '');
      const candidates = [url, `./public/${clean}`, clean];
      for (const cand of candidates) {
        if (fs.existsSync(cand)) {
          return fs.readFileSync(cand, 'utf8');
        }
      }
    } catch {
      // Fall through
    }
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onload = () => {
        if (xhr.status === 200 || (xhr.status === 0 && xhr.responseText)) {
          resolve(xhr.responseText);
        } else {
          reject(new Error(`XHR failed for ${url} (status: ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error(`XHR network error for ${url}`));
      xhr.send(null);
    });
  }

  const res = await fetch(url);
  return await res.text();
}

export class TreeSitterHighlighter implements ILineTokensProvider {
  private static isInitialized = false;
  private static initPromise: Promise<void> | null = null;
  private static loadedLanguages: Map<string, Parser.Language> = new Map();
  private static loadedQueries: Map<string, Parser.Query> = new Map();
  private static languageLoadPromises: Map<string, Promise<Parser.Language | null>> = new Map();
  private static readonly PARSE_CHUNK_SIZE = 32768;
  private static readonly QUERY_OVERSCAN_LINES = 32;
  private static readonly ASYNC_PARSE_THRESHOLD_BYTES = 128 * 1024;
  private static readonly PREFIX_PARSE_LINES = 200;
  private static readonly PREFIX_PARSE_MAX_BYTES = 24 * 1024;
  private static readonly TIME_SLICE_MICROS = 4_000;
  private static readonly ASYNC_YIELD_MS = 16;
  private static readonly MAX_ASYNC_PASSES = 3000;
  private static readonly LARGE_EDIT_DEBOUNCE_MS = 450;

  private currentLanguage: string;
  private loadedParserLanguage: string | null = null;
  private parser: Parser | null = null;
  private tree: Parser.Tree | null = null;
  private buffer: ITextBuffer | null = null;
  private lineTokensMap: Map<number, ILineToken[]> = new Map();
  private tokenizedLines: Set<number> = new Set();
  private parseGeneration = 0;
  private asyncParseTimer: ReturnType<typeof setTimeout> | null = null;
  private editDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private asyncParseInProgress = false;
  private isPartialTree = false;
  private asyncIdleResolvers: Array<() => void> = [];
  private asyncUpdateListeners: Set<() => void> = new Set();

  constructor(language: string = 'javascript') {
    this.currentLanguage = language;
    if (TreeSitterHighlighter.isInitialized) {
      this.initParser(language);
    }
  }

  /**
   * Initialize the web-tree-sitter WebAssembly core.
   * Can be called once upfront or triggered automatically via ready().
   */
  static async init(options?: ITreeSitterInitOptions): Promise<void> {
    if (TreeSitterHighlighter.isInitialized) return;
    if (TreeSitterHighlighter.initPromise) return TreeSitterHighlighter.initPromise;

    TreeSitterHighlighter.initPromise = (async () => {
      const defaultLocate = (scriptName: string) => {
        const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
        if (isNode) {
          return `./public/${scriptName}`;
        }
        if (typeof window !== 'undefined' && window.location && window.location.href) {
          return getBaseUrl() + scriptName;
        }
        return `./public/${scriptName}`;
      };

      await Parser.init({
        locateFile: options?.locateFile || defaultLocate
      });
      TreeSitterHighlighter.isInitialized = true;
    })();

    return TreeSitterHighlighter.initPromise;
  }

  /**
   * Load and register a language WASM grammar into the cache.
   * Also attempts to load matching highlights.scm query if available.
   */
  static async loadLanguage(
    name: string,
    wasmPathOrUrl?: string,
    scmPathOrUrl?: string
  ): Promise<Parser.Language | null> {
    await TreeSitterHighlighter.init();
    const existingLang = TreeSitterHighlighter.loadedLanguages.get(name);
    if (existingLang) {
      if (!TreeSitterHighlighter.loadedQueries.has(name)) {
        await TreeSitterHighlighter.loadQuery(name, scmPathOrUrl);
      }
      return existingLang;
    }

    const cacheKey = wasmPathOrUrl || scmPathOrUrl ? `${name}|${wasmPathOrUrl || ''}|${scmPathOrUrl || ''}` : name;
    const pending = TreeSitterHighlighter.languageLoadPromises.get(cacheKey);
    if (pending) {
      return pending;
    }

    const loadTask = (async (): Promise<Parser.Language | null> => {
      const defaultPath = () => {
        const fileName = name.startsWith('tree-sitter-') ? `${name}.wasm` : `tree-sitter-${name}.wasm`;
        if (typeof window !== 'undefined' || typeof document !== 'undefined') {
          return getBaseUrl() + fileName;
        }
        return `./public/${fileName}`;
      };

      const target = wasmPathOrUrl || defaultPath();
      let lang: Parser.Language | undefined;
      try {
        const wasmBytes = await fetchBinaryAsset(target);
        lang = await Parser.Language.load(wasmBytes);
        TreeSitterHighlighter.loadedLanguages.set(name, lang);
      } catch (err) {
        console.warn(`[TreeSitterHighlighter] Failed to load language grammar '${name}' from ${target}:`, err);
        return null;
      }

      // Attempt to load associated .scm queries (Helix / Neovim highlights)
      if (!TreeSitterHighlighter.loadedQueries.has(name) && lang) {
        await TreeSitterHighlighter.loadQuery(name, scmPathOrUrl);
      }

      return lang;
    })();

    TreeSitterHighlighter.languageLoadPromises.set(cacheKey, loadTask);
    try {
      return await loadTask;
    } finally {
      TreeSitterHighlighter.languageLoadPromises.delete(cacheKey);
    }
  }

  /**
   * Load and register an SCM query (e.g. highlights.scm) for a loaded language.
   */
  static async loadQuery(name: string, scmPathOrUrl?: string): Promise<Parser.Query | null> {
    const lang = TreeSitterHighlighter.loadedLanguages.get(name);
    if (!lang) return null;

    if (TreeSitterHighlighter.loadedQueries.has(name)) {
      return TreeSitterHighlighter.loadedQueries.get(name)!;
    }

    try {
      let scmText = '';
      const defaultQueryPath = () => {
        const fileName = `queries/${name}.scm`;
        if (typeof window !== 'undefined' || typeof document !== 'undefined') {
          return `${getBaseUrl()}${fileName}`;
        }
        return `./public/${fileName}`;
      };
      const url = scmPathOrUrl || defaultQueryPath();
      try {
        scmText = await fetchTextAsset(url);
      } catch (e) {
        // Fallback or ignore if query missing
      }

      if (scmText && scmText.trim().length > 0) {
        const query = lang.query(scmText);
        TreeSitterHighlighter.loadedQueries.set(name, query);
        return query;
      }
    } catch {
      // If query fails to compile, we gracefully fall back to AST visitor
    }

    return null;
  }

  /**
   * Directly register an SCM query instance.
   */
  static registerQuery(name: string, query: Parser.Query): void {
    TreeSitterHighlighter.loadedQueries.set(name, query);
  }

  /**
   * Check if a language has already been loaded.
   */
  static hasLanguage(name: string): boolean {
    return TreeSitterHighlighter.loadedLanguages.has(name);
  }

  /**
   * Directly register an already-loaded Language instance.
   */
  static registerLanguage(name: string, language: Parser.Language): void {
    TreeSitterHighlighter.loadedLanguages.set(name, language);
  }

  /**
   * Async initialization for Browser & Android WebView environments where WASM
   * must be compiled and instantiated asynchronously.
   */
  async ready(wasmUrl?: string, scmUrl?: string): Promise<boolean> {
    try {
      await TreeSitterHighlighter.init();
      if (!TreeSitterHighlighter.hasLanguage(this.currentLanguage)) {
        await TreeSitterHighlighter.loadLanguage(this.currentLanguage, wasmUrl, scmUrl);
      }
      return this.initParser(this.currentLanguage);
    } catch {
      return false;
    }
  }

  /**
   * Factory method to construct and asynchronously initialize a highlighter.
   */
  static async create(language: string = 'javascript', wasmUrl?: string, scmUrl?: string): Promise<TreeSitterHighlighter> {
    const highlighter = new TreeSitterHighlighter(language);
    await highlighter.ready(wasmUrl, scmUrl);
    return highlighter;
  }

  /**
   * Set or switch active programming language (e.g. 'javascript', 'typescript', 'python').
   */
  setLanguage(language: string): boolean {
    const langLoaded = TreeSitterHighlighter.loadedLanguages.has(language);
    if (
      this.currentLanguage === language &&
      this.parser &&
      this.loadedParserLanguage === language &&
      langLoaded
    ) {
      return true;
    }
    this.cancelAsyncParse();
    if (this.currentLanguage !== language) {
      this.currentLanguage = language;
      this.loadedParserLanguage = null;
      if (this.tree) {
        try { this.tree.delete(); } catch (_) {}
        this.tree = null;
      }
      this.isPartialTree = false;
      this.lineTokensMap.clear();
      this.tokenizedLines.clear();
    }
    return this.initParser(language);
  }

  getLanguage(): string {
    return this.currentLanguage;
  }

  isLanguageReady(): boolean {
    return Boolean(
      this.parser &&
      this.loadedParserLanguage === this.currentLanguage &&
      TreeSitterHighlighter.loadedLanguages.has(this.currentLanguage)
    );
  }

  onAsyncUpdate(callback: () => void): () => void {
    this.asyncUpdateListeners.add(callback);
    return () => {
      this.asyncUpdateListeners.delete(callback);
    };
  }

  isParsingAsync(): boolean {
    return this.asyncParseInProgress;
  }

  waitForIdle(): Promise<void> {
    if (!this.asyncParseInProgress) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.asyncIdleResolvers.push(resolve);
    });
  }

  private resolveAsyncIdle(): void {
    if (this.asyncIdleResolvers.length === 0) return;
    const resolvers = this.asyncIdleResolvers;
    this.asyncIdleResolvers = [];
    for (let i = 0; i < resolvers.length; i++) {
      resolvers[i]();
    }
  }

  private notifyAsyncUpdate(): void {
    for (const cb of this.asyncUpdateListeners) {
      try {
        cb();
      } catch (_) {}
    }
  }

  private cancelAsyncParse(): void {
    this.parseGeneration++;
    if (this.editDebounceTimer !== null) {
      clearTimeout(this.editDebounceTimer);
      this.editDebounceTimer = null;
    }
    if (this.asyncParseTimer !== null) {
      clearTimeout(this.asyncParseTimer);
      this.asyncParseTimer = null;
    }
    if (this.asyncParseInProgress) {
      this.asyncParseInProgress = false;
      if (this.parser) {
        try {
          this.parser.setTimeoutMicros(0);
          this.parser.reset();
        } catch (_) {}
      }
      this.resolveAsyncIdle();
    }
  }

  dispose(): void {
    this.cancelAsyncParse();
    this.asyncUpdateListeners.clear();
    if (this.tree) {
      try { this.tree.delete(); } catch (_) {}
      this.tree = null;
    }
    this.isPartialTree = false;
    if (this.parser) {
      try { this.parser.delete(); } catch (_) {}
      this.parser = null;
    }
    this.lineTokensMap.clear();
    this.tokenizedLines.clear();
    this.buffer = null;
  }

  /**
   * Initialize parser instance for the given language if loaded.
   */
  private initParser(language: string): boolean {
    const lang = TreeSitterHighlighter.loadedLanguages.get(language);
    if (!lang) {
      this.loadedParserLanguage = null;
      return false;
    }

    try {
      if (!this.parser) {
        this.parser = new Parser();
      }
      this.parser.setLanguage(lang);
      this.loadedParserLanguage = language;
      return true;
    } catch (err) {
      this.loadedParserLanguage = null;
      console.warn(`[TreeSitterHighlighter] setLanguage failed for '${language}':`, err);
      return false;
    }
  }

  /**
   * Stream directly from ITextBuffer to web-tree-sitter in 4KB UTF-16 chunks
   * without allocating a full-document string via buffer.getText().
   */
  private createBufferInput(buffer: ITextBuffer): Parser.Input {
    return (startIndex: number, _startPoint?: Parser.Point, endIndex?: number): string | null => {
      const docLen = buffer.getLength();
      if (startIndex < 0 || startIndex >= docLen) {
        // web-tree-sitter's getText() passes an explicit endIndex for predicate checks (#match?/#eq?)
        // and accesses `.length` unconditionally on the return value; parser chunk reads omit endIndex.
        return endIndex !== undefined ? '' : null;
      }
      const targetEnd = endIndex !== undefined
        ? Math.min(docLen, endIndex)
        : Math.min(docLen, startIndex + TreeSitterHighlighter.PARSE_CHUNK_SIZE);
      if (targetEnd <= startIndex) {
        return endIndex !== undefined ? '' : null;
      }
      const startPos = buffer.getPositionAt(startIndex);
      let endPos = buffer.getPositionAt(targetEnd);
      let slice = buffer.getValueInRange(
        new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column)
      );
      if (endIndex === undefined && slice.length > 0 && targetEnd < docLen) {
        const lastCode = slice.charCodeAt(slice.length - 1);
        if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
          endPos = buffer.getPositionAt(targetEnd + 1);
          slice = buffer.getValueInRange(
            new Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column)
          );
        }
      }
      return slice;
    };
  }

  private computePreviewIncludedRange(buffer: ITextBuffer): Parser.Range | null {
    const lineCount = buffer.getLineCount();
    if (lineCount <= 0) return null;

    const eolLen = buffer.getEOL().length;
    const maxLines = Math.min(lineCount, TreeSitterHighlighter.PREFIX_PARSE_LINES);
    let endIndex = 0;
    let lastRow = 0;
    let lastCol = 0;

    for (let line = 1; line <= maxLines; line++) {
      const lineLen = buffer.getLineLength(line);
      const nextEnd = endIndex + lineLen + (line < lineCount ? eolLen : 0);
      if (line > 1 && nextEnd > TreeSitterHighlighter.PREFIX_PARSE_MAX_BYTES) {
        break;
      }
      lastRow = line - 1;
      lastCol = lineLen;
      endIndex = nextEnd;
      if (endIndex >= TreeSitterHighlighter.PREFIX_PARSE_MAX_BYTES) {
        break;
      }
    }

    if (endIndex <= 0) return null;
    return {
      startIndex: 0,
      endIndex,
      startPosition: { row: 0, column: 0 },
      endPosition: { row: lastRow, column: lastCol }
    };
  }

  private parsePrefixSync(buffer: ITextBuffer, inputFn: Parser.Input): void {
    if (!this.parser) return;
    const previewRange = this.computePreviewIncludedRange(buffer);
    if (!previewRange) return;

    try {
      this.parser.setTimeoutMicros(0);
      this.parser.reset();
      const previewTree = this.parser.parse(inputFn, undefined, { includedRanges: [previewRange] });
      if (this.tree) {
        try { this.tree.delete(); } catch (_) {}
      }
      this.tree = previewTree ?? null;
      this.isPartialTree = Boolean(this.tree);
    } catch {
      if (this.tree) {
        try { this.tree.delete(); } catch (_) {}
        this.tree = null;
      }
      this.isPartialTree = false;
    }
    this.lineTokensMap.clear();
    this.tokenizedLines.clear();
  }

  private scheduleAsyncFullParse(buffer: ITextBuffer, generation: number, reuseTree?: Parser.Tree): void {
    if (!this.parser) return;
    this.asyncParseInProgress = true;
    this.parser.reset();
    this.parser.setTimeoutMicros(TreeSitterHighlighter.TIME_SLICE_MICROS);

    const inputFn = this.createBufferInput(buffer);
    let passes = 0;

    const step = () => {
      this.asyncParseTimer = null;
      if (generation !== this.parseGeneration || this.buffer !== buffer || !this.parser) {
        return;
      }

      passes++;
      let parsedTree: Parser.Tree | null = null;
      let timedOut = false;

      try {
        parsedTree = this.parser.parse(inputFn, passes === 1 ? reuseTree : undefined) ?? null;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Parsing failed') && passes < TreeSitterHighlighter.MAX_ASYNC_PASSES) {
          timedOut = true;
        }
      }

      if (generation !== this.parseGeneration || this.buffer !== buffer || !this.parser) {
        if (parsedTree) {
          try { parsedTree.delete(); } catch (_) {}
        }
        return;
      }

      if (timedOut) {
        this.asyncParseTimer = setTimeout(step, TreeSitterHighlighter.ASYNC_YIELD_MS);
        return;
      }

      try {
        this.parser.setTimeoutMicros(0);
        if (!parsedTree) {
          this.parser.reset();
        }
      } catch (_) {}

      this.asyncParseInProgress = false;

      if (parsedTree) {
        if (this.tree) {
          try { this.tree.delete(); } catch (_) {}
        }
        this.tree = parsedTree;
        this.isPartialTree = false;
        this.lineTokensMap.clear();
        this.tokenizedLines.clear();
        this.notifyAsyncUpdate();
      }

      this.resolveAsyncIdle();
    };

    this.asyncParseTimer = setTimeout(step, 0);
  }

  /**
   * Parse or incrementally update the Tree-sitter CST.
   * For large buffers (>128KB), parses a fast viewport prefix synchronously
   * and completes the full CST in non-blocking ~10ms time slices.
   * Line tokens are queried lazily for the visible viewport via prepareViewport() / getLineTokens().
   */
  update(buffer: ITextBuffer, edits?: ITreeSitterEdit | ITreeSitterEdit[]): void {
    this.buffer = buffer;
    if (!this.parser || this.loadedParserLanguage !== this.currentLanguage) {
      this.cancelAsyncParse();
      if (this.tree) {
        try { this.tree.delete(); } catch (_) {}
        this.tree = null;
      }
      this.isPartialTree = false;
      this.lineTokensMap.clear();
      this.tokenizedLines.clear();
      return;
    }

    const docLen = buffer.getLength();
    if (docLen === 0) {
      this.cancelAsyncParse();
      if (this.tree) {
        try { this.tree.delete(); } catch (_) {}
        this.tree = null;
      }
      this.isPartialTree = false;
      this.lineTokensMap.clear();
      this.tokenizedLines.clear();
      return;
    }

    try {
      const inputFn = this.createBufferInput(buffer);
      const editList = edits ? (Array.isArray(edits) ? edits : [edits]) : null;
      const isLargeDoc = docLen > TreeSitterHighlighter.ASYNC_PARSE_THRESHOLD_BYTES;

      if (editList && editList.length > 0 && isLargeDoc) {
        // Non-blocking large-file edit path: apply O(1) tree.edit + token-line shift immediately,
        // then debounce time-sliced re-parse so rapid typing / held Backspace never freezes UI.
        this.cancelAsyncParse();
        if (this.tree) {
          for (let i = 0; i < editList.length; i++) {
            this.tree.edit(editList[i]);
          }
          if (editList.length === 1) {
            this.applyCacheEditAndInvalidate(editList[0], []);
          } else {
            this.lineTokensMap.clear();
            this.tokenizedLines.clear();
          }
        } else {
          this.lineTokensMap.clear();
          this.tokenizedLines.clear();
        }

        const gen = this.parseGeneration;
        this.asyncParseInProgress = true;
        this.editDebounceTimer = setTimeout(() => {
          this.editDebounceTimer = null;
          if (gen !== this.parseGeneration || this.buffer !== buffer || !this.parser) {
            return;
          }
          const reuse = this.tree && !this.isPartialTree ? this.tree : undefined;
          this.scheduleAsyncFullParse(buffer, gen, reuse);
        }, TreeSitterHighlighter.LARGE_EDIT_DEBOUNCE_MS);
        return;
      }

      if (editList && editList.length > 0 && (this.isPartialTree || this.asyncParseInProgress)) {
        this.cancelAsyncParse();
        this.parsePrefixSync(buffer, inputFn);
        this.scheduleAsyncFullParse(buffer, this.parseGeneration);
        return;
      }

      if (editList && editList.length > 0 && this.tree) {
        const oldTree = this.tree;
        for (let i = 0; i < editList.length; i++) {
          oldTree.edit(editList[i]);
        }

        const newTree = this.parser.parse(inputFn, oldTree);
        if (!newTree) {
          this.lineTokensMap.clear();
          this.tokenizedLines.clear();
          return;
        }

        const changedRanges = oldTree.getChangedRanges(newTree);
        try { oldTree.delete(); } catch (_) {}
        this.tree = newTree;
        this.isPartialTree = false;

        if (editList.length === 1) {
          this.applyCacheEditAndInvalidate(editList[0], changedRanges);
        } else {
          this.lineTokensMap.clear();
          this.tokenizedLines.clear();
        }
      } else if (isLargeDoc) {
        this.cancelAsyncParse();
        if (this.tree) {
          try { this.tree.delete(); } catch (_) {}
          this.tree = null;
        }
        this.isPartialTree = false;
        this.lineTokensMap.clear();
        this.tokenizedLines.clear();
        this.parsePrefixSync(buffer, inputFn);
        this.scheduleAsyncFullParse(buffer, this.parseGeneration);
      } else {
        this.cancelAsyncParse();
        if (this.tree) {
          try { this.tree.delete(); } catch (_) {}
          this.tree = null;
        }
        this.isPartialTree = false;
        this.lineTokensMap.clear();
        this.tokenizedLines.clear();
        this.parser.setTimeoutMicros(0);
        this.tree = this.parser.parse(inputFn) ?? null;
      }
    } catch {
      this.cancelAsyncParse();
      // Fallback: clear stale tree/tokens on unexpected parser error
      if (this.tree) {
        try { this.tree.delete(); } catch (_) {}
        this.tree = null;
      }
      this.isPartialTree = false;
      this.lineTokensMap.clear();
      this.tokenizedLines.clear();
    }
  }

  /**
   * Shift cached line numbers after a single edit and invalidate changed AST ranges.
   */
  private applyCacheEditAndInvalidate(edit: ITreeSitterEdit, changedRanges: Parser.Range[]): void {
    const editStartLine = edit.startPosition.row + 1;
    const oldEndLine = edit.oldEndPosition.row + 1;
    const newEndLine = edit.newEndPosition.row + 1;
    const rowDelta = newEndLine - oldEndLine;

    if (this.tokenizedLines.size > 0) {
      if (rowDelta !== 0) {
        const nextTokenized = new Set<number>();
        const nextTokensMap = new Map<number, ILineToken[]>();

        for (const line of this.tokenizedLines) {
          if (line < editStartLine) {
            nextTokenized.add(line);
            const toks = this.lineTokensMap.get(line);
            if (toks) nextTokensMap.set(line, toks);
          } else if (line > oldEndLine) {
            const shifted = line + rowDelta;
            nextTokenized.add(shifted);
            const toks = this.lineTokensMap.get(line);
            if (toks) nextTokensMap.set(shifted, toks);
          }
        }
        this.tokenizedLines = nextTokenized;
        this.lineTokensMap = nextTokensMap;
      }

      // Always invalidate edited lines (plus immediate neighbors)
      const invStart = Math.max(1, editStartLine - 1);
      const invEnd = newEndLine + 1;
      for (let line = invStart; line <= invEnd; line++) {
        this.tokenizedLines.delete(line);
        this.lineTokensMap.delete(line);
      }

      // Invalidate any AST ranges reported changed by Tree-sitter
      for (let i = 0; i < changedRanges.length; i++) {
        const r = changedRanges[i];
        const rStart = r.startPosition.row + 1;
        const rEnd = r.endPosition.row + 1;
        for (const line of Array.from(this.tokenizedLines)) {
          if (line >= rStart && line <= rEnd) {
            this.tokenizedLines.delete(line);
            this.lineTokensMap.delete(line);
          }
        }
      }
    }
  }

  /**
   * Ensure all lines in the visible viewport (plus overscan) are tokenized.
   * Avoids querying off-screen AST nodes in large files.
   */
  prepareViewport(
    startLineNumber: number,
    endLineNumber: number,
    overscan: number = TreeSitterHighlighter.QUERY_OVERSCAN_LINES
  ): void {
    if (!this.tree || !this.buffer) return;
    const lineCount = this.buffer.getLineCount();
    if (lineCount <= 0) return;

    const clampedStart = Math.max(1, Math.min(startLineNumber, lineCount));
    const clampedEnd = Math.max(clampedStart, Math.min(endLineNumber, lineCount));

    let missingStart = -1;
    let missingEnd = -1;
    for (let line = clampedStart; line <= clampedEnd; line++) {
      if (!this.tokenizedLines.has(line)) {
        if (missingStart === -1) missingStart = line;
        missingEnd = line;
      }
    }

    if (missingStart === -1) {
      return;
    }

    // Expand into overscan only as far as un-tokenized neighbors exist (avoids re-querying 64 cached lines on 1-line edit)
    let winStart = missingStart;
    while (winStart > 1 && missingStart - winStart < overscan && !this.tokenizedLines.has(winStart - 1)) {
      winStart--;
    }
    let winEnd = missingEnd;
    while (winEnd < lineCount && winEnd - missingEnd < overscan && !this.tokenizedLines.has(winEnd + 1)) {
      winEnd++;
    }
    this.tokenizeRange(winStart, winEnd);
  }

  /**
   * Return cached tokens for a line without triggering new Tree-sitter queries.
   */
  getLineTokensIfCached(lineNumber: number): ILineToken[] | undefined {
    return this.lineTokensMap.get(lineNumber);
  }

  /**
   * Get token spans for a specific 1-based line number (lazily queries a small window if uncached).
   */
  getLineTokens(lineNumber: number): ILineToken[] | undefined {
    if (!this.tokenizedLines.has(lineNumber)) {
      if (this.tree && this.buffer) {
        const lineCount = this.buffer.getLineCount();
        if (lineNumber >= 1 && lineNumber <= lineCount) {
          const overscan = TreeSitterHighlighter.QUERY_OVERSCAN_LINES;
          this.tokenizeRange(
            Math.max(1, lineNumber - overscan),
            Math.min(lineCount, lineNumber + overscan)
          );
        }
      }
    }
    return this.lineTokensMap.get(lineNumber);
  }

  private tokenizeRange(startLine: number, endLine: number): void {
    if (!this.tree || !this.buffer) return;

    for (let line = startLine; line <= endLine; line++) {
      this.tokenizedLines.add(line);
      this.lineTokensMap.delete(line);
    }

    // Partial preview trees only cover the first PREFIX_PARSE_LINES lines
    if (this.isPartialTree && startLine > TreeSitterHighlighter.PREFIX_PARSE_LINES) {
      return;
    }

    const query = TreeSitterHighlighter.loadedQueries.get(this.currentLanguage);
    if (!query) return;

    this.collectTokensFromQuery(query, this.tree.rootNode, this.buffer, startLine, endLine);
  }

  /**
   * Collect tokens using SCM pattern matches scoped to [startLine, endLine].
   */
  private collectTokensFromQuery(
    query: Parser.Query,
    root: Parser.SyntaxNode,
    buffer: ITextBuffer,
    startLine: number,
    endLine: number
  ): void {
    const startPoint: Parser.Point = { row: startLine - 1, column: 0 };
    const endPoint: Parser.Point = { row: endLine, column: 0 };
    let captures: Parser.QueryCapture[];
    try {
      captures = query.captures(root, startPoint, endPoint);
    } catch {
      return;
    }
    const minRow = startLine - 1;
    const maxRow = endLine - 1;

    for (let c = 0; c < captures.length; c++) {
      const capture = captures[c];
      const tokenType = this.mapCaptureNameToType(capture.name);
      if (!tokenType) continue;

      const node = capture.node;
      const startPos = node.startPosition;
      const endPos = node.endPosition;

      if (startPos.row === endPos.row) {
        if (startPos.row < minRow || startPos.row > maxRow) continue;
        this.applyTokenToLine(startPos.row + 1, startPos.column, endPos.column, tokenType);
      } else {
        const rStart = Math.max(startPos.row, minRow);
        const rEnd = Math.min(endPos.row, maxRow);
        for (let r = rStart; r <= rEnd; r++) {
          const lineNum = r + 1;
          const lineLen = buffer.getLineLength(lineNum);
          const startCol = r === startPos.row ? startPos.column : 0;
          const endCol = r === endPos.row ? endPos.column : lineLen;

          if (endCol > startCol) {
            this.applyTokenToLine(lineNum, startCol, endCol, tokenType);
          }
        }
      }
    }
  }

  private applyTokenToLine(lineNumber: number, startIndex: number, endIndex: number, type: string): void {
    if (endIndex <= startIndex) return;
    let existing = this.lineTokensMap.get(lineNumber);
    if (!existing) {
      this.lineTokensMap.set(lineNumber, [{ startIndex, endIndex, type }]);
      return;
    }
    // Fast append path: tokens inside tokenizeRange are freshly allocated, so in-place push is safe
    const last = existing[existing.length - 1];
    if (startIndex >= last.endIndex) {
      existing.push({ startIndex, endIndex, type });
      return;
    }
    const updated = this.applyInterval(existing, startIndex, endIndex, type);
    this.lineTokensMap.set(lineNumber, updated);
  }

  /**
   * 1D Interval overwriting / carving algorithm:
   * Splits and replaces overlapping parent/earlier tokens with the more specific inner/later token.
   */
  private applyInterval(list: ILineToken[], newStart: number, newEnd: number, type: string): ILineToken[] {
    if (newEnd <= newStart) return list;
    const result: ILineToken[] = [];
    const insertedToken: ILineToken = { startIndex: newStart, endIndex: newEnd, type };
    let inserted = false;

    for (const token of list) {
      if (token.endIndex <= newStart) {
        result.push(token);
      } else if (token.startIndex >= newEnd) {
        if (!inserted) {
          result.push(insertedToken);
          inserted = true;
        }
        result.push(token);
      } else {
        // Overlaps with new token: preserve left portion strictly before newStart
        if (token.startIndex < newStart) {
          result.push({
            startIndex: token.startIndex,
            endIndex: newStart,
            type: token.type
          });
        }
        if (!inserted) {
          result.push(insertedToken);
          inserted = true;
        }
        // Preserve right portion strictly after newEnd
        if (token.endIndex > newEnd) {
          result.push({
            startIndex: newEnd,
            endIndex: token.endIndex,
            type: token.type
          });
        }
      }
    }

    if (!inserted) {
      result.push(insertedToken);
    }

    return result;
  }

  /**
   * Map SCM capture names (e.g. 'keyword.control', 'function.method') to theme scopes.
   */
  private mapCaptureNameToType(name: string): string | undefined {
    if (name.startsWith('keyword')) return 'keyword';
    if (name.startsWith('tag') || name === 'tag') return 'tag';
    if (name.startsWith('attribute')) return 'attribute';
    if (name.startsWith('function.builtin')) return 'function-builtin';
    if (name.startsWith('function.method')) return 'function-method';
    if (name.startsWith('function') || name === 'constructor') return 'function';
    if (name.startsWith('string')) return 'string';
    if (name.startsWith('constant.numeric')) return 'number';
    if (name.startsWith('constant.builtin')) return 'constant-builtin';
    if (name.startsWith('constant')) return 'constant';
    if (name.startsWith('comment')) return 'comment';
    if (name.startsWith('type.builtin')) return 'type-builtin';
    if (name.startsWith('type')) return 'type';
    if (name.startsWith('operator')) return 'operator';
    if (name.startsWith('variable.parameter')) return 'variable-parameter';
    if (name.startsWith('variable.builtin')) return 'variable-builtin';
    if (name.startsWith('variable.other.member') || name === 'property') return 'property';
    if (name.startsWith('variable')) return 'variable';
    if (name.startsWith('punctuation')) return 'punctuation';
    if (name.startsWith('namespace')) return 'type';
    if (name.startsWith('label')) return 'label';
    return undefined;
  }
}
