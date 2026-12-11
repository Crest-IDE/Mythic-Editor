/**
 * Mythic Editor - Tree-sitter Syntax Highlighter
 *
 * Official web-tree-sitter WebAssembly integration for Mythic's ITextBuffer
 * and RenderedLinesCollection tokenization engine. Pure SCM Query-driven
 * syntax highlighting (Helix / Neovim standard).
 */

import Parser from 'web-tree-sitter';
import { ITextBuffer } from '../core/buffer/ITextBuffer';
import { IPosition } from '../core/model/Position';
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

/**
 * Read-only view of a Tree-sitter syntax node.
 *
 * Instances are frozen snapshots-by-reference: they expose node data and
 * navigation only, never the underlying Parser.Tree (whose edit()/delete()
 * would mutate parser state) and never the Parser.Query objects. A view
 * becomes invalid as soon as the owning highlighter replaces, edits, or
 * deletes its tree; accessing it afterwards throws so stale AST data can
 * never be read silently. Re-query via getRootNode() / nodeAtPoint().
 */
export interface ISyntaxNode {
  readonly type: string;
  readonly text: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startPosition: Readonly<Parser.Point>;
  readonly endPosition: Readonly<Parser.Point>;
  readonly childCount: number;
  readonly namedChildCount: number;
  readonly children: readonly ISyntaxNode[];
  readonly namedChildren: readonly ISyntaxNode[];
  readonly parent: ISyntaxNode | null;
  readonly firstChild: ISyntaxNode | null;
  readonly firstNamedChild: ISyntaxNode | null;
  readonly lastChild: ISyntaxNode | null;
  readonly lastNamedChild: ISyntaxNode | null;
  readonly nextSibling: ISyntaxNode | null;
  readonly previousSibling: ISyntaxNode | null;
  readonly nextNamedSibling: ISyntaxNode | null;
  readonly previousNamedSibling: ISyntaxNode | null;
  isNamed(): boolean;
  isMissing(): boolean;
  hasError(): boolean;
  hasChanges(): boolean;
  child(index: number): ISyntaxNode | null;
  namedChild(index: number): ISyntaxNode | null;
  childForFieldName(fieldName: string): ISyntaxNode | null;
  equals(other: ISyntaxNode): boolean;
}

export interface ISyntaxCapture {
  readonly name: string;
  readonly node: ISyntaxNode;
}

class SyntaxNodeFacade implements ISyntaxNode {
  readonly #raw: Parser.SyntaxNode;
  readonly #tree: Parser.Tree;
  readonly #generation: number;
  readonly #isValid: () => boolean;
  readonly #startPosition: Readonly<Parser.Point>;
  readonly #endPosition: Readonly<Parser.Point>;
  #children: readonly ISyntaxNode[] | null = null;
  #namedChildren: readonly ISyntaxNode[] | null = null;

  constructor(raw: Parser.SyntaxNode, tree: Parser.Tree, generation: number, isValid: () => boolean) {
    this.#raw = raw;
    this.#tree = tree;
    this.#generation = generation;
    this.#isValid = isValid;
    this.#startPosition = Object.freeze({ row: raw.startPosition.row, column: raw.startPosition.column });
    this.#endPosition = Object.freeze({ row: raw.endPosition.row, column: raw.endPosition.column });
    Object.freeze(this);
  }

  private assertValid(): void {
    if (!this.#isValid()) {
      throw new Error(
        'Syntax node is no longer valid: the underlying tree was replaced or edited. ' +
        'Call getRootNode() or nodeAtPoint() again to obtain a current node.'
      );
    }
  }

  private wrap(raw: Parser.SyntaxNode | null): ISyntaxNode | null {
    return raw ? new SyntaxNodeFacade(raw, this.#tree, this.#generation, this.#isValid) : null;
  }

  get type(): string {
    this.assertValid();
    return this.#raw.type;
  }

  get text(): string {
    this.assertValid();
    return this.#raw.text;
  }

  get startIndex(): number {
    this.assertValid();
    return this.#raw.startIndex;
  }

  get endIndex(): number {
    this.assertValid();
    return this.#raw.endIndex;
  }

  get startPosition(): Readonly<Parser.Point> {
    this.assertValid();
    return this.#startPosition;
  }

  get endPosition(): Readonly<Parser.Point> {
    this.assertValid();
    return this.#endPosition;
  }

  get childCount(): number {
    this.assertValid();
    return this.#raw.childCount;
  }

  get namedChildCount(): number {
    this.assertValid();
    return this.#raw.namedChildCount;
  }

  get children(): readonly ISyntaxNode[] {
    this.assertValid();
    if (this.#children === null) {
      this.#children = Object.freeze(this.#raw.children.map((child) => this.wrap(child)!));
    }
    return this.#children;
  }

  get namedChildren(): readonly ISyntaxNode[] {
    this.assertValid();
    if (this.#namedChildren === null) {
      this.#namedChildren = Object.freeze(this.#raw.namedChildren.map((child) => this.wrap(child)!));
    }
    return this.#namedChildren;
  }

  get parent(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.parent);
  }

  get firstChild(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.firstChild);
  }

  get firstNamedChild(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.firstNamedChild);
  }

  get lastChild(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.lastChild);
  }

  get lastNamedChild(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.lastNamedChild);
  }

  get nextSibling(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.nextSibling);
  }

  get previousSibling(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.previousSibling);
  }

  get nextNamedSibling(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.nextNamedSibling);
  }

  get previousNamedSibling(): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.previousNamedSibling);
  }

  isNamed(): boolean {
    this.assertValid();
    return this.#raw.isNamed();
  }

  isMissing(): boolean {
    this.assertValid();
    return this.#raw.isMissing();
  }

  hasError(): boolean {
    this.assertValid();
    return this.#raw.hasError();
  }

  hasChanges(): boolean {
    this.assertValid();
    return this.#raw.hasChanges();
  }

  child(index: number): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.child(index));
  }

  namedChild(index: number): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.namedChild(index));
  }

  childForFieldName(fieldName: string): ISyntaxNode | null {
    this.assertValid();
    return this.wrap(this.#raw.childForFieldName(fieldName));
  }

  equals(other: ISyntaxNode): boolean {
    if (!(other instanceof SyntaxNodeFacade)) return false;
    this.assertValid();
    other.assertValid();
    if (this.#tree !== other.#tree || this.#generation !== other.#generation) return false;
    return this.#raw.id === other.#raw.id;
  }
}

function positionToPoint(position: IPosition): Parser.Point {
  return {
    row: Math.max(0, Math.floor(position.lineNumber) - 1),
    column: Math.max(0, Math.floor(position.column) - 1)
  };
}

export class TreeSitterHighlighter implements ILineTokensProvider {
  private static isInitialized = false;
  private static initPromise: Promise<void> | null = null;
  private static loadedLanguages: Map<string, Parser.Language> = new Map();
  // language -> queryName -> query. The default queryName is 'highlights',
  // which preserves the pre-existing single-query loading behaviour.
  private static loadedQueries: Map<string, Map<string, Parser.Query>> = new Map();
  // Original (pre-shadow) deleters for registry-owned queries, used only for
  // internal disposal on replacement; unreachable by external callers.
  private static queryDisposers: WeakMap<Parser.Query, () => void> = new WeakMap();
  private static queryLoadPromises: Map<string, Promise<Parser.Query | null>> = new Map();
  private static languageLoadPromises: Map<string, Promise<Parser.Language | null>> = new Map();
  private static readonly PARSE_CHUNK_SIZE = 32768;
  private static readonly QUERY_OVERSCAN_LINES = 32;
  private static readonly CAPTURE_CACHE_MAX_ENTRIES = 32;
  private static readonly ASYNC_PARSE_THRESHOLD_BYTES = 128 * 1024;
  private static readonly PREFIX_PARSE_LINES = 200;
  private static readonly PREFIX_PARSE_MAX_BYTES = 24 * 1024;
  private static readonly TIME_SLICE_MICROS = 10_000;
  private static readonly MAX_ASYNC_PASSES = 1500;
  private static readonly ASYNC_SLICE_YIELD_MS = 8;
  private static readonly LARGE_EDIT_DEBOUNCE_MS = 120;

  private currentLanguage: string;
  private loadedParserLanguage: string | null = null;
  private parser: Parser | null = null;
  private tree: Parser.Tree | null = null;
  private astGeneration = 0;
  private captureCache: Map<string, { readonly query: Parser.Query; readonly result: readonly ISyntaxCapture[] }> = new Map();
  private captureCacheTree: Parser.Tree | null = null;
  private captureCacheGeneration = -1;
  private buffer: ITextBuffer | null = null;
  private lineTokensMap: Map<number, ILineToken[]> = new Map();
  private tokenizedLines: Set<number> = new Set();
  private parseGeneration = 0;
  private asyncParseTimer: ReturnType<typeof setTimeout> | null = null;
  private largeEditDebounceTimer: ReturnType<typeof setTimeout> | null = null;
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
    scmPathOrUrl?: string,
    queryName: string = 'highlights'
  ): Promise<Parser.Language | null> {
    await TreeSitterHighlighter.init();
    const existingLang = TreeSitterHighlighter.loadedLanguages.get(name);
    if (existingLang) {
      if (!TreeSitterHighlighter.hasLoadedQuery(name, queryName)) {
        await TreeSitterHighlighter.loadQuery(name, scmPathOrUrl, queryName);
      }
      return existingLang;
    }

    const cacheKey = `${name}|${wasmPathOrUrl || ''}|${scmPathOrUrl || ''}|${queryName}`;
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
      if (!TreeSitterHighlighter.hasLoadedQuery(name, queryName) && lang) {
        await TreeSitterHighlighter.loadQuery(name, scmPathOrUrl, queryName);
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
   * The returned query is owned by the registry: it is shared with every
   * highlighter instance, so callers must not call `delete()` on it (doing
   * so throws) — the registry disposes it only when it is replaced.
   */
  static async loadQuery(
    name: string,
    scmPathOrUrl?: string,
    queryName: string = 'highlights'
  ): Promise<Parser.Query | null> {
    const lang = TreeSitterHighlighter.loadedLanguages.get(name);
    if (!lang) return null;

    const existing = TreeSitterHighlighter.getLoadedQuery(name, queryName);
    if (existing) {
      return existing;
    }

    const cacheKey = `${name}|${queryName}|${scmPathOrUrl || ''}`;
    const pending = TreeSitterHighlighter.queryLoadPromises.get(cacheKey);
    if (pending) {
      return pending;
    }

    const loadTask = (async (): Promise<Parser.Query | null> => {
      try {
        let scmText = '';
        const defaultQueryPath = () => {
          const fileName = queryName === 'highlights'
            ? `queries/${name}.scm`
            : `queries/${name}/${queryName}.scm`;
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
          TreeSitterHighlighter.setLoadedQuery(name, queryName, query);
          return query;
        }
      } catch {
        // If query fails to compile, we gracefully fall back to AST visitor
      }

      return null;
    })();

    TreeSitterHighlighter.queryLoadPromises.set(cacheKey, loadTask);
    try {
      return await loadTask;
    } finally {
      if (TreeSitterHighlighter.queryLoadPromises.get(cacheKey) === loadTask) {
        TreeSitterHighlighter.queryLoadPromises.delete(cacheKey);
      }
    }
  }

  /**
   * Directly register an SCM query instance for a language under a query
   * name. The default name is 'highlights', matching the historical
   * single-query behaviour of registerQuery(name, query).
   *
   * Ownership transfers to the registry on registration: the query is
   * shared by all highlighter instances, so the caller must not call
   * `delete()` on it afterwards (doing so throws). The registry disposes
   * the query itself when it is replaced and no longer referenced.
   */
  static registerQuery(name: string, query: Parser.Query, queryName: string = 'highlights'): void {
    TreeSitterHighlighter.setLoadedQuery(name, queryName, query);
  }

  private static getLoadedQuery(language: string, queryName: string): Parser.Query | undefined {
    return TreeSitterHighlighter.loadedQueries.get(language)?.get(queryName);
  }

  private static hasLoadedQuery(language: string, queryName: string): boolean {
    return TreeSitterHighlighter.getLoadedQuery(language, queryName) !== undefined;
  }

  private static setLoadedQuery(language: string, queryName: string, query: Parser.Query): void {
    TreeSitterHighlighter.ownQuery(query);
    let byName = TreeSitterHighlighter.loadedQueries.get(language);
    if (!byName) {
      byName = new Map<string, Parser.Query>();
      TreeSitterHighlighter.loadedQueries.set(language, byName);
    }
    const displaced = byName.get(queryName);
    byName.set(queryName, query);
    if (displaced && displaced !== query && !TreeSitterHighlighter.isQueryStillRegistered(displaced)) {
      TreeSitterHighlighter.disposeOwnedQuery(displaced);
    }
  }

  private static isQueryStillRegistered(query: Parser.Query): boolean {
    for (const byName of TreeSitterHighlighter.loadedQueries.values()) {
      for (const registered of byName.values()) {
        if (registered === query) return true;
      }
    }
    return false;
  }

  /**
   * Take registry ownership of a query: stash its original deleter for
   * internal disposal only, then shadow `delete()` with a throwing stub so
   * external holders cannot free a query other instances still execute.
   * Internal disposal bypasses the stub via the stashed bound deleter.
   */
  private static ownQuery(query: Parser.Query): void {
    if (TreeSitterHighlighter.queryDisposers.has(query)) return;
    try {
      TreeSitterHighlighter.queryDisposers.set(query, query.delete.bind(query) as () => void);
      Object.defineProperty(query, 'delete', {
        configurable: false,
        writable: false,
        value: () => {
          throw new Error(
            'Tree-sitter query is registry-owned and must not be deleted by callers.'
          );
        }
      });
    } catch {
      // Non-extensible query objects cannot be shadowed; their stashed
      // deleter (if stored) still serves internal disposal on replacement.
    }
  }

  private static disposeOwnedQuery(query: Parser.Query): void {
    const dispose = TreeSitterHighlighter.queryDisposers.get(query);
    if (dispose) {
      TreeSitterHighlighter.queryDisposers.delete(query);
      try { dispose(); } catch (_) {}
      return;
    }
    try { query.delete(); } catch (_) {}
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
      this.setTree(null);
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
    if (this.largeEditDebounceTimer !== null) {
      clearTimeout(this.largeEditDebounceTimer);
      this.largeEditDebounceTimer = null;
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

  /**
   * Replace the current tree, deleting the old one. Every replacement bumps
   * the AST generation so previously handed-out SyntaxNodeFacade views are
   * invalidated instead of silently reading a deleted tree.
   */
  private setTree(newTree: Parser.Tree | null): void {
    if (this.tree && this.tree !== newTree) {
      try { this.tree.delete(); } catch (_) {}
    }
    this.tree = newTree;
    this.astGeneration++;
  }

  /** Invalidate handed-out node views after an in-place tree.edit(). */
  private invalidateAstSnapshot(): void {
    this.astGeneration++;
  }

  private wrapNode(raw: Parser.SyntaxNode): ISyntaxNode {
    const generation = this.astGeneration;
    const tree = this.tree;
    return new SyntaxNodeFacade(
      raw,
      tree!,
      generation,
      () => this.astGeneration === generation && this.tree === tree
    );
  }

  /**
   * Read-only root of the current CST, or null when nothing is parsed
   * (no buffer yet, empty buffer, language not ready, or disposed).
   */
  getRootNode(): ISyntaxNode | null {
    if (!this.tree) return null;
    try {
      const root = this.tree.rootNode;
      return root ? this.wrapNode(root) : null;
    } catch {
      return null;
    }
  }

  /**
   * Smallest named node at a 1-based editor position, or null when nothing
   * is parsed. Positions outside the text resolve per Tree-sitter rules
   * (typically to the root node).
   */
  nodeAtPoint(position: IPosition): ISyntaxNode | null {
    if (!this.tree || !position || !Number.isFinite(position.lineNumber) || !Number.isFinite(position.column)) {
      return null;
    }
    try {
      const point = positionToPoint(position);
      const raw = this.tree.rootNode.namedDescendantForPosition(point, point);
      return raw ? this.wrapNode(raw) : null;
    } catch {
      return null;
    }
  }

  /**
   * Captures of a registered query (default: 'highlights') for the current
   * language and tree, optionally restricted to a 1-based range. Returns an
   * empty array when no tree is parsed or the query name is not registered;
   * the underlying Parser.Query is never exposed.
   */
  captures(
    queryName: string = 'highlights',
    range?: { readonly start?: IPosition; readonly end?: IPosition }
  ): readonly ISyntaxCapture[] {
    if (!this.tree) return Object.freeze([]);
    const query = TreeSitterHighlighter.getLoadedQuery(this.currentLanguage, queryName);
    if (!query) return Object.freeze([]);

    try {
      const root = this.tree.rootNode;
      const startPoint: Parser.Point = range?.start ? positionToPoint(range.start) : { row: 0, column: 0 };
      const endPoint: Parser.Point = range?.end
        ? positionToPoint(range.end)
        : { row: root.endPosition.row, column: root.endPosition.column };

      // Results are cached per (tree identity + generation, query, range).
      // Partial (prefix) trees are never cached: their results would be
      // incomplete once the async full parse installs the real tree, which
      // also changes identity/generation and would miss this cache anyway.
      const cacheable = !this.isPartialTree;
      const cacheKey = `${queryName}|${startPoint.row},${startPoint.column}-${endPoint.row},${endPoint.column}`;
      if (cacheable) {
        if (this.captureCacheTree !== this.tree || this.captureCacheGeneration !== this.astGeneration) {
          this.captureCache.clear();
          this.captureCacheTree = this.tree;
          this.captureCacheGeneration = this.astGeneration;
        }
        const cached = this.captureCache.get(cacheKey);
        if (cached && cached.query === query) {
          return cached.result;
        }
      }

      const rawCaptures = query.captures(root, startPoint, endPoint);
      const result = Object.freeze(
        rawCaptures.map((capture) => Object.freeze({
          name: capture.name,
          node: this.wrapNode(capture.node)
        }))
      );

      if (cacheable) {
        if (this.captureCache.size >= TreeSitterHighlighter.CAPTURE_CACHE_MAX_ENTRIES) {
          this.captureCache.clear();
        }
        this.captureCache.set(cacheKey, { query, result });
      }
      return result;
    } catch {
      return Object.freeze([]);
    }
  }

  dispose(): void {
    this.cancelAsyncParse();
    this.asyncUpdateListeners.clear();
    this.setTree(null);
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
    const docLen = buffer.getLength();
    return (startIndex: number, _startPoint?: Parser.Point, endIndex?: number): string | null => {
      if (startIndex < 0 || startIndex >= docLen) {
        return null;
      }
      let targetEnd = endIndex !== undefined
        ? Math.min(docLen, endIndex)
        : Math.min(docLen, startIndex + TreeSitterHighlighter.PARSE_CHUNK_SIZE);
      if (targetEnd <= startIndex) {
        return null;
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
      this.setTree(previewTree ?? null);
      this.isPartialTree = Boolean(this.tree);
    } catch {
      this.setTree(null);
      this.isPartialTree = false;
    }
    this.lineTokensMap.clear();
    this.tokenizedLines.clear();
  }

  private scheduleAsyncFullParse(buffer: ITextBuffer, generation: number): void {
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
        parsedTree = this.parser.parse(inputFn) ?? null;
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
        this.asyncParseTimer = setTimeout(step, TreeSitterHighlighter.ASYNC_SLICE_YIELD_MS);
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
        this.setTree(parsedTree);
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
      this.setTree(null);
      this.isPartialTree = false;
      this.lineTokensMap.clear();
      this.tokenizedLines.clear();
      return;
    }

    const docLen = buffer.getLength();
    if (docLen === 0) {
      this.cancelAsyncParse();
      this.setTree(null);
      this.isPartialTree = false;
      this.lineTokensMap.clear();
      this.tokenizedLines.clear();
      return;
    }

    try {
      const inputFn = this.createBufferInput(buffer);
      const editList = edits ? (Array.isArray(edits) ? edits : [edits]) : null;
      const isLargeDoc = docLen > TreeSitterHighlighter.ASYNC_PARSE_THRESHOLD_BYTES;

      if (editList && editList.length > 0 && (this.isPartialTree || this.asyncParseInProgress)) {
        this.cancelAsyncParse();
        if (this.tree) {
          for (let i = 0; i < editList.length; i++) {
            this.tree.edit(editList[i]);
          }
          this.invalidateAstSnapshot();
          if (editList.length === 1) {
            this.applyCacheEditAndInvalidate(editList[0], []);
          } else {
            this.lineTokensMap.clear();
            this.tokenizedLines.clear();
          }
        }
        const gen = this.parseGeneration;
        this.asyncParseInProgress = true;
        this.largeEditDebounceTimer = setTimeout(() => {
          this.largeEditDebounceTimer = null;
          if (gen !== this.parseGeneration || this.buffer !== buffer || !this.parser) {
            return;
          }
          const latestInput = this.createBufferInput(buffer);
          this.parsePrefixSync(buffer, latestInput);
          this.scheduleAsyncFullParse(buffer, gen);
        }, TreeSitterHighlighter.LARGE_EDIT_DEBOUNCE_MS);
        return;
      }

      if (editList && editList.length > 0 && this.tree) {
        const oldTree = this.tree;
        for (let i = 0; i < editList.length; i++) {
          oldTree.edit(editList[i]);
        }
        this.invalidateAstSnapshot();

        const newTree = this.parser.parse(inputFn, oldTree);
        if (!newTree) {
          this.lineTokensMap.clear();
          this.tokenizedLines.clear();
          return;
        }

        const changedRanges = oldTree.getChangedRanges(newTree);
        this.setTree(newTree);
        this.isPartialTree = false;

        if (editList.length === 1) {
          this.applyCacheEditAndInvalidate(editList[0], changedRanges);
        } else {
          this.lineTokensMap.clear();
          this.tokenizedLines.clear();
        }
      } else if (isLargeDoc) {
        this.cancelAsyncParse();
        this.setTree(null);
        this.isPartialTree = false;
        this.lineTokensMap.clear();
        this.tokenizedLines.clear();
        this.parsePrefixSync(buffer, inputFn);
        this.scheduleAsyncFullParse(buffer, this.parseGeneration);
      } else {
        this.cancelAsyncParse();
        this.setTree(null);
        this.isPartialTree = false;
        this.lineTokensMap.clear();
        this.tokenizedLines.clear();
        this.parser.setTimeoutMicros(0);
        this.setTree(this.parser.parse(inputFn) ?? null);
      }
    } catch {
      this.cancelAsyncParse();
      // Fallback: clear stale tree/tokens on unexpected parser error
      this.setTree(null);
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

    const winStart = Math.max(1, missingStart - overscan);
    const winEnd = Math.min(lineCount, missingEnd + overscan);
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

    const query = TreeSitterHighlighter.getLoadedQuery(this.currentLanguage, 'highlights');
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
    const captures = query.captures(root, startPoint, endPoint);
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
