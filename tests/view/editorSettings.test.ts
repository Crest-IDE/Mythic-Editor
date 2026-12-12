import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { Position } from '../../src/core/model/Position';
import { Range } from '../../src/core/model/Range';
import { WrappingIndent } from '../../src/core/model';
import {
  CompletionItemKind,
  InsertTextRule,
  ResolvedCompletionItem,
  type ICompletionItem,
  type ICompletionList,
  type ICompletionProvider,
} from '../../src/core/suggest/CompletionTypes';
import { CompletionModel, LineContext } from '../../src/core/suggest/CompletionModel';
import { EditorView } from '../../src/view/EditorView';
import {
  EDITOR_SETTING_DEFINITIONS,
  getEditorSettingDefault,
  wrappingIndentFromSetting,
  wrappingIndentToSetting,
} from '../../src/view/EditorSettings';
import { setupMockDom } from '../helpers/mockDom';

function definition(id: string) {
  const def = EDITOR_SETTING_DEFINITIONS.find((d) => d.id === id);
  if (!def) throw new Error(`missing setting definition ${id}`);
  return def;
}

describe('EDITOR_SETTING_DEFINITIONS schema structure', () => {
  it('has unique ids', () => {
    const ids = EDITOR_SETTING_DEFINITIONS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
  });

  it('is JSON-serializable', () => {
    const roundTripped = JSON.parse(JSON.stringify(EDITOR_SETTING_DEFINITIONS));
    expect(roundTripped).toEqual(EDITOR_SETTING_DEFINITIONS);
  });

  it('declares valid defaults for every type', () => {
    for (const def of EDITOR_SETTING_DEFINITIONS) {
      expect(def.description.length, def.id).toBeGreaterThan(0);
      expect(def.category.length, def.id).toBeGreaterThan(0);
      expect(['application', 'language']).toContain(def.scope);
      switch (def.type) {
        case 'boolean':
          expect(typeof def.default, def.id).toBe('boolean');
          break;
        case 'int':
          expect(typeof def.default, def.id).toBe('number');
          expect(Number.isInteger(def.default), def.id).toBe(true);
          break;
        case 'number':
          expect(typeof def.default, def.id).toBe('number');
          break;
        case 'string':
          expect(typeof def.default, def.id).toBe('string');
          break;
        case 'enum':
          expect(typeof def.default, def.id).toBe('string');
          expect(def.options?.includes(def.default as string), def.id).toBe(true);
          expect(new Set(def.options).size, def.id).toBe(def.options?.length);
          break;
      }
      if (def.type === 'int' || def.type === 'number') {
        const value = def.default as number;
        if (def.min !== undefined) expect(value, def.id).toBeGreaterThanOrEqual(def.min);
        if (def.max !== undefined) expect(value, def.id).toBeLessThanOrEqual(def.max);
      }
    }
  });

  it('getEditorSettingDefault returns declared defaults and throws on unknown ids', () => {
    expect(getEditorSettingDefault<number>('editor.fontSize')).toBe(definition('editor.fontSize').default);
    expect(() => getEditorSettingDefault('editor.doesNotExist')).toThrow();
  });
});

describe('schema defaults match actual EditorView behavior', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    const env = setupMockDom({ width: 800, height: 600 });
    mount = env.createMount() as unknown as HTMLElement;
  });

  function createEditor(text: string, options?: ConstructorParameters<typeof EditorView>[2]): EditorView {
    return new EditorView(mount, new PieceTreeTextBuffer(text, '\n'), options);
  }

  it('typography and core option defaults', () => {
    const editor = createEditor('hello world');
    const anyEditor = editor as any;

    expect(editor.rootElement.style.fontSize).toBe(`${definition('editor.fontSize').default}px`);
    expect(anyEditor.metrics.fontFamily).toBe(definition('editor.fontFamily').default);
    expect(editor.getWordWrap()).toBe(definition('editor.wordWrap').default);
    expect(anyEditor.wordWrapColumn).toBe(definition('editor.wordWrapColumn').default);
    expect(anyEditor.wordBreak).toBe(definition('editor.wordBreak').default);
    expect(anyEditor.foldingEnabled).toBe(definition('editor.folding').default);
    expect(anyEditor.lineNumbers).toBe(definition('editor.lineNumbers').default);
    expect(editor.getRenderLineHighlight()).toBe(definition('editor.renderLineHighlight').default);
    expect(anyEditor.matchBrackets).toBe(definition('editor.matchBrackets').default);
    // Schema represents wrappingIndent by name; engine stores the numeric enum.
    expect(definition('editor.wrappingIndent').default).toBe('same');
    expect(anyEditor.wrappingIndent).toBe(WrappingIndent.Same);

    expect(anyEditor.indentGuides.options.indentation).toBe(
      definition('editor.guides.indentation').default
    );
    expect(anyEditor.indentGuides.options.highlightActiveIndentation).toBe(
      definition('editor.guides.highlightActiveIndentation').default
    );

    editor.dispose();
  });

  it('tabSize default applies when detection is disabled', () => {
    const editor = createEditor('a\n\tb', { detectIndentation: false });
    expect(editor.getTabSize()).toBe(definition('editor.tabSize').default);
    expect((editor as any).indentSize).toBe(definition('editor.indentSize').default);
    editor.dispose();
  });

  it('detectIndentation defaults to on (guesses from content)', () => {
    const text = ['one', '  two', '  three', '    four', '  five', 'six'].join('\n');
    const editor = createEditor(text);
    expect(editor.getTabSize()).toBe(2);
    editor.dispose();
  });

  it('explicit tabSize beats indentation detection', () => {
    const text = ['one', '  two', '  three', '    four', '  five', 'six'].join('\n');
    const editor = createEditor(text, { tabSize: 4 });
    expect(editor.getTabSize()).toBe(4);
    editor.dispose();
  });

  it('detection disabled uses the language tab size', () => {
    const editor = createEditor('hello', { languageId: 'typescript', detectIndentation: false });
    expect(editor.getTabSize()).toBe(2); // typescript language configuration
    editor.dispose();
  });

  it('wrappingIndent setting values map to the numeric enum', () => {
    expect(wrappingIndentFromSetting('none')).toBe(WrappingIndent.None);
    expect(wrappingIndentFromSetting('same')).toBe(WrappingIndent.Same);
    expect(wrappingIndentFromSetting('indent')).toBe(WrappingIndent.Indent);
    expect(wrappingIndentFromSetting('deepIndent')).toBe(WrappingIndent.DeepIndent);
    expect(wrappingIndentToSetting(WrappingIndent.None)).toBe('none');
    expect(wrappingIndentToSetting(WrappingIndent.Same)).toBe('same');
    expect(wrappingIndentToSetting(WrappingIndent.Indent)).toBe('indent');
    expect(wrappingIndentToSetting(WrappingIndent.DeepIndent)).toBe('deepIndent');
    expect(() => wrappingIndentFromSetting('bogus')).toThrow();
    expect(() => wrappingIndentFromSetting('')).toThrow();
    expect(() => wrappingIndentFromSetting('Same')).toThrow();
  });

  it('matchBrackets updates at runtime via updateOptions', () => {
    const editor = createEditor('a(bc)d');
    editor.setPosition(new Position(1, 4)); // inside "(bc)", not on a bracket

    // Default 'always': enclosing pair is found.
    expect((editor as any).matchBrackets).toBe(definition('editor.matchBrackets').default);
    expect(editor.matchBracket()).not.toBeNull();

    editor.updateOptions({ matchBrackets: 'never' });
    expect(editor.matchBracket()).toBeNull();

    editor.updateOptions({ matchBrackets: 'always' });
    expect(editor.matchBracket()).not.toBeNull();

    editor.dispose();
  });

  it('wrappingIndent accepts numeric and string forms in constructor and updateOptions', () => {
    const numeric = createEditor('hello world this is a long line', {
      wrappingIndent: WrappingIndent.DeepIndent,
    });
    expect((numeric as any).wrappingIndent).toBe(WrappingIndent.DeepIndent);
    numeric.dispose();

    const viaString = createEditor('hello world this is a long line', {
      wrappingIndent: 'indent' as any,
    });
    expect((viaString as any).wrappingIndent).toBe(WrappingIndent.Indent);

    viaString.updateOptions({ wrappingIndent: 'deepIndent' as any });
    expect((viaString as any).wrappingIndent).toBe(WrappingIndent.DeepIndent);

    viaString.updateOptions({ wrappingIndent: WrappingIndent.None });
    expect((viaString as any).wrappingIndent).toBe(WrappingIndent.None);

    expect(() => viaString.updateOptions({ wrappingIndent: 'bogus' as any })).toThrow();
    viaString.dispose();
  });
});

describe('schema suggest defaults match actual Suggest behavior', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    const env = setupMockDom({ width: 800, height: 3600 });
    mount = env.createMount() as unknown as HTMLElement;
    // ViewSuggestWidget rows use el.dataset, which the shared mock lacks.
    const createElement = (globalThis as any).document.createElement.bind((globalThis as any).document);
    (globalThis as any).document.createElement = (tag: string) => {
      const el = createElement(tag);
      el.dataset = {};
      return el;
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function flushSuggest(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    await Promise.resolve();
  }

  it('word-based suggestions are on by default', async () => {
    const editor = new EditorView(
      mount,
      new PieceTreeTextBuffer('alpha alpine beta', '\n')
    );
    editor.setPosition(new Position(1, 3)); // after "al"
    editor.triggerSuggest();
    await flushSuggest();

    const controller = editor.getSuggestController();
    expect(controller.isSuggestWidgetVisible).toBe(true);

    // Widget display defaults (showIcons/showInlineDetails/showStatusBar all true).
    const widgetEl = (controller as any).widget?.element as HTMLElement | undefined;
    expect(widgetEl?.classList.contains('no-icons')).toBe(false);
    expect(widgetEl?.classList.contains('no-inline-details')).toBe(false);
    expect(widgetEl?.classList.contains('with-status-bar')).toBe(true);

    editor.dispose();
  });

  it('quickSuggestionsDelay defaults to 10ms', async () => {
    vi.useFakeTimers();
    const editor = new EditorView(mount, new PieceTreeTextBuffer('test testing', '\n'));
    editor.setPosition(new Position(1, 5)); // after "test", before the space
    editor.focus();

    editor.typeText('i'); // "testi" is a prefix of "testing": auto-trigger scheduled
    await vi.advanceTimersByTimeAsync(9);
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    // Flush the async provider chain (zero-timer hops + microtasks).
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    }
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);
    expect(definition('editor.suggest.quickSuggestionsDelay').default).toBe(10);

    editor.dispose();
  });

  it('acceptSuggestionOnEnter defaults to on', async () => {
    const editor = new EditorView(mount, new PieceTreeTextBuffer('al', '\n'));
    editor.setPosition(new Position(1, 3));
    editor.registerCompletionProvider({
      provideCompletionItems: () => [
        {
          label: 'alpha',
          kind: CompletionItemKind.Text,
          insertText: 'alpha',
          range: new Range(1, 1, 1, 3),
        },
      ],
    });
    editor.triggerSuggest();
    await flushSuggest();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    const handled = (editor.getSuggestController() as any).handleKeyDown({
      key: 'Enter',
      preventDefault() {},
    });
    expect(handled).toBe(true);
    expect(editor.getBuffer().getText()).toBe('alpha');

    editor.dispose();
  });

  it('suggestMemory defaults to first', () => {
    const editor = new EditorView(mount, new PieceTreeTextBuffer('x', '\n'));
    expect((editor.getSuggestController() as any).memory.mode).toBe(
      definition('editor.suggest.suggestMemory').default
    );
    editor.dispose();
  });

  function registerAlphaProvider(editor: EditorView, extra: Record<string, unknown> = {}): void {
    editor.registerCompletionProvider({
      provideCompletionItems: () => [
        {
          label: 'alpha',
          kind: CompletionItemKind.Text,
          insertText: 'alpha',
          range: new Range(1, 1, 1, 3),
          ...extra,
        },
      ],
    });
  }

  it('enabled=false suppresses suggestions (default true)', async () => {
    const editor = new EditorView(mount, new PieceTreeTextBuffer('al', '\n'), {
      suggest: { enabled: false },
    });
    editor.setPosition(new Position(1, 3));
    registerAlphaProvider(editor);
    editor.triggerSuggest();
    await flushSuggest();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);
    editor.dispose();
  });

  it('quickSuggestions=false suppresses auto-trigger (default true)', async () => {
    vi.useFakeTimers();
    const editor = new EditorView(mount, new PieceTreeTextBuffer('test testing', '\n'), {
      suggest: { quickSuggestions: false },
    });
    editor.setPosition(new Position(1, 5));
    editor.focus();
    editor.typeText('i');
    await vi.advanceTimersByTimeAsync(50);
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);
    editor.dispose();
  });

  it('acceptSuggestionOnCommitCharacter defaults to true', async () => {
    const editor = new EditorView(mount, new PieceTreeTextBuffer('con', '\n'), {
      suggest: { wordBasedSuggestions: false, quickSuggestionsDelay: 0 },
    });
    editor.setPosition(new Position(1, 4));
    editor.registerCompletionProvider({
      provideCompletionItems: () => [
        {
          label: 'console',
          kind: CompletionItemKind.Variable,
          commitCharacters: ['.'],
          range: new Range(1, 1, 1, 4),
        },
      ],
    });
    editor.triggerSuggest();
    await flushSuggest();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    editor.typeText('.');
    expect(editor.getBuffer().getText()).toBe('console.');
    editor.dispose();
  });

  it('insertMode defaults to insert (accepts at cursor, keeps following text)', async () => {
    const makeEditor = (insertMode?: 'insert' | 'replace') => {
      const e = new EditorView(
        mount,
        new PieceTreeTextBuffer('al', '\n'),
        insertMode ? { suggest: { insertMode } } : undefined
      );
      e.setPosition(new Position(1, 2)); // between "a" and "l"
      e.registerCompletionProvider({
        provideCompletionItems: () => [
          {
            label: 'alpha',
            kind: CompletionItemKind.Text,
            insertText: 'alpha',
            range: {
              insert: new Range(1, 1, 1, 2),
              replace: new Range(1, 1, 1, 3),
            },
          },
        ],
      });
      return e;
    };

    const byDefault = makeEditor();
    byDefault.triggerSuggest();
    await flushSuggest();
    expect(byDefault.getSuggestController().isSuggestWidgetVisible).toBe(true);
    byDefault.acceptSuggestion();
    expect(byDefault.getBuffer().getText()).toBe('alpha' + 'l'); // insert: keeps following "l"
    byDefault.dispose();

    const replaced = makeEditor('replace');
    replaced.triggerSuggest();
    await flushSuggest();
    replaced.acceptSuggestion();
    expect(replaced.getBuffer().getText()).toBe('alpha'); // whole range replaced
    replaced.dispose();
  });

  it('reopenOnDelete defaults to false (widget stays closed after delete)', async () => {
    const editor = new EditorView(mount, new PieceTreeTextBuffer('alpha', '\n'));
    editor.setPosition(new Position(1, 3));
    registerAlphaProvider(editor);
    editor.triggerSuggest();
    await flushSuggest();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    (editor.getSuggestController() as any).handleKeyDown({
      key: 'Escape',
      preventDefault() {},
    });
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);

    (editor as any).handleDeleteBackward();
    await flushSuggest();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);
    editor.dispose();
  });

  it('snippetsPreventQuickSuggestions defaults to false (auto-trigger works in snippets)', async () => {
    vi.useFakeTimers();
    const editor = new EditorView(mount, new PieceTreeTextBuffer('testing test', '\n'));
    editor.setPosition(new Position(1, 13)); // end of document
    editor.focus();
    editor.insertSnippet('$1'); // active snippet session at cursor, no text change
    expect((editor as any).suggestController.snippetSession.isActive).toBe(true);

    editor.typeText('i'); // "testi" prefixes "testing"
    await vi.advanceTimersByTimeAsync(10);
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    }
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);
    editor.dispose();
  });

  it('partial suggest options merge over defaults; explicit false preserved; cache invalidates on update', async () => {
    vi.useFakeTimers();
    const editor = new EditorView(mount, new PieceTreeTextBuffer('test testing', '\n'), {
      suggest: { quickSuggestionsDelay: 0 },
    });
    const host = (editor.getSuggestController() as any)._host;
    // Partial merge: explicit 0 kept, other defaults filled in.
    expect(host.getOptions().quickSuggestionsDelay).toBe(0);
    expect(host.getOptions().wordBasedSuggestions).toBe(true);
    expect(host.getOptions().enabled).toBe(true);

    editor.setPosition(new Position(1, 5));
    editor.focus();
    editor.typeText('i'); // delay 0 -> immediate run
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    }
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    // Explicit false override + cache invalidation via updateOptions.
    editor.updateOptions({ suggest: { enabled: false } });
    expect(host.getOptions().enabled).toBe(false);
    expect(host.getOptions().quickSuggestionsDelay).toBe(0);

    editor.dispose();
  });

  it('resolved suggest cache invalidates when delay changes via updateOptions', async () => {
    vi.useFakeTimers();
    const editor = new EditorView(mount, new PieceTreeTextBuffer('test testing', '\n'));
    editor.setPosition(new Position(1, 5));
    editor.focus();

    editor.typeText('i'); // scheduled with default 10ms
    await vi.advanceTimersByTimeAsync(9);
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);

    // Changing the delay must invalidate the cached resolved options.
    editor.updateOptions({ suggest: { quickSuggestionsDelay: 0 } });
    editor.typeText('n'); // "testin" still prefixes "testing"
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    }
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    editor.dispose();
  });
});

describe('suggest model-level defaults (CompletionModel)', () => {
  const dummyProvider: ICompletionProvider = {
    provideCompletionItems: () => [],
  };

  function makeItem(label: string, opts: Partial<ICompletionItem> = {}): ResolvedCompletionItem {
    const pos = new Position(1, 3);
    const completion: ICompletionItem = {
      label,
      range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 3 },
      ...opts,
    };
    const list: ICompletionList = { suggestions: [completion], incomplete: false };
    return new ResolvedCompletionItem(pos, completion, list, dummyProvider);
  }

  it('snippetSuggestions defaults to inline ordering', () => {
    const build = (mode?: 'top' | 'bottom' | 'inline' | 'none') =>
      new CompletionModel(
        [
          makeItem('aaa', { kind: CompletionItemKind.Text }),
          makeItem('aab', {
            kind: CompletionItemKind.Snippet,
            insertTextRules: InsertTextRule.InsertAsSnippet,
          }),
          makeItem('aac', { kind: CompletionItemKind.Text }),
        ],
        3,
        new LineContext('aa', 0),
        mode ? { snippetSuggestions: mode } : undefined
      ).items.map((i) => i.textLabel);

    const byDefault = build();
    expect(byDefault).toEqual(build('inline'));
    expect(build('top')[0]).toBe('aab');
    expect(build('bottom').at(-1)).toBe('aab');
    expect(build('none')).not.toContain('aab');
  });

  it('matchOnWordStartOnly defaults to true (weak first match excluded)', () => {
    const build = (mode?: boolean) =>
      new CompletionModel(
        [makeItem('xalpha')],
        6,
        new LineContext('alpha', 0),
        mode === undefined ? undefined : { matchOnWordStartOnly: mode }
      ).items.map((i) => i.textLabel);

    expect(build()).toEqual([]);
    expect(build(true)).toEqual([]);
    expect(build(false)).toEqual(['xalpha']);
  });

  it('localityBonus defaults to false (distance ignored)', () => {
    const item = makeItem('alpha', { distance: 42 });
    const byDefault = new CompletionModel([item], 6, new LineContext('alpha', 0));
    expect((byDefault.items[0] as any).distance).toBe(0);

    const withBonus = new CompletionModel(
      [makeItem('alpha', { distance: 42 })],
      6,
      new LineContext('alpha', 0),
      { localityBonus: true }
    );
    expect((withBonus.items[0] as any).distance).toBe(42);
  });

  it('filterGraceful defaults to true (resolved options reach the model)', async () => {
    const env = setupMockDom({ width: 800, height: 600 });
    const mount = env.createMount() as unknown as HTMLElement;
    const editor = new EditorView(mount, new PieceTreeTextBuffer('alpha', '\n'));
    editor.setPosition(new Position(1, 3));
    editor.triggerSuggest();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    await Promise.resolve();
    const model = (editor.getSuggestController() as any).model;
    const completionModel = model?._completionModel ?? model?.completionModel;
    expect(completionModel?._options?.filterGraceful).toBe(true);
    editor.dispose();
  });
});
