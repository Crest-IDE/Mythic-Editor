import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PieceTreeTextBuffer } from '../../src/core/buffer/PieceTreeTextBuffer';
import { Range } from '../../src/core/model/Range';
import { Selection } from '../../src/core/model/Selection';
import {
  CompletionItemKind,
  CompletionTriggerKind,
  ICompletionContext,
  ICompletionItem,
  ICompletionProvider,
  InsertTextRule
} from '../../src/core/suggest/CompletionTypes';
import { EditorView } from '../../src/view/EditorView';

class MockClassList {
  private readonly classes = new Set<string>();
  constructor(initial = '') {
    initial
      .split(/\s+/)
      .filter(Boolean)
      .forEach(c => this.classes.add(c));
  }
  add(...tokens: string[]): void {
    tokens.forEach(t => this.classes.add(t));
  }
  remove(...tokens: string[]): void {
    tokens.forEach(t => this.classes.delete(t));
  }
  contains(token: string): boolean {
    return this.classes.has(token);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.classes.add(token);
      return true;
    }
    if (force === false) {
      this.classes.delete(token);
      return false;
    }
    if (this.classes.has(token)) {
      this.classes.delete(token);
      return false;
    }
    this.classes.add(token);
    return true;
  }
}

class MockElement {
  childNodes: MockElement[] = [];
  parentNode: MockElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  classList = new MockClassList();
  id = '';
  type = '';
  value = '';
  readOnly = false;
  scrollTop = 0;
  scrollLeft = 0;
  offsetWidth = 260;
  clientWidth = 800;
  clientHeight = 600;
  private _className = '';
  private _textContent = '';
  private readonly listeners: Record<string, Array<(e: any) => void>> = {};

  get firstChild(): MockElement | null {
    return this.childNodes[0] ?? null;
  }

  get parentElement(): MockElement | null {
    return this.parentNode;
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
    this.classList = new MockClassList(val);
  }

  get textContent(): string {
    if (this.childNodes.length === 0) {
      return this._textContent;
    }
    return this.childNodes.map(c => c.textContent).join('');
  }

  set textContent(val: string) {
    this.childNodes = [];
    this._textContent = val;
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  addEventListener(type: string, cb: (e: any) => void): void {
    if (!this.listeners[type]) {
      this.listeners[type] = [];
    }
    this.listeners[type].push(cb);
  }

  removeEventListener(): void {}

  dispatchEvent(event: any): void {
    const list = this.listeners[event.type];
    if (list) {
      for (const cb of list) {
        cb(event);
      }
    }
  }

  closest(): null {
    return null;
  }

  focus(): void {}
  blur(): void {}
}

function flushMicrotasks(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('SuggestController & EditorView E2E Integration', () => {
  let container: MockElement;

  beforeEach(() => {
    (globalThis as any).document = {
      createElement: () => new MockElement(),
      createTextNode: (text: string) => {
        const node = new MockElement();
        node.textContent = text;
        return node;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      body: new MockElement()
    };
    (globalThis as any).window = {
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    container = new MockElement();
  });

  afterEach(() => {
    delete (globalThis as any).document;
    delete (globalThis as any).window;
  });

  it('cancels stale async requests and triggers on triggerCharacters (including surrogate pairs)', async () => {
    const buffer = new PieceTreeTextBuffer('obj');
    const editor = new EditorView(container as unknown as HTMLElement, buffer, {
      languageId: 'typescript',
      suggest: { wordBasedSuggestions: false, quickSuggestionsDelay: 0 }
    });
    editor.setSelection(new Selection(1, 4, 1, 4));

    const cancelledTokens: boolean[] = [];
    let resolveSlow: ((items: ICompletionItem[]) => void) | undefined;

    const slowProvider: ICompletionProvider = {
      triggerCharacters: ['.', '🚀'],
      provideCompletionItems(_buf, _pos, ctx, token) {
        if (ctx.triggerCharacter === '🚀') {
          return [{ label: 'rocketLaunch', kind: CompletionItemKind.Function }];
        }
        return new Promise(resolve => {
          token.onCancellationRequested(() => cancelledTokens.push(true));
          resolveSlow = resolve;
        });
      }
    };

    editor.registerCompletionProvider(slowProvider, 'typescript');

    // Type "." -> starts slow async request
    editor.typeText('.');
    await flushMicrotasks();

    // Moving selection cancels the in-flight request
    editor.setSelection(new Selection(1, 1, 1, 1));
    editor.getSuggestController().onDidChangeSelection(new Selection(1, 1, 1, 1), 'pointer');
    expect(cancelledTokens.length).toBe(1);

    resolveSlow?.([{ label: 'staleItem' }]);
    await flushMicrotasks();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);

    // Surrogate-pair trigger character 🚀
    editor.setSelection(new Selection(1, 5, 1, 5));
    editor.typeText('🚀');
    await flushMicrotasks();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);
    expect(editor.getSuggestController().model.completionModel?.items[0].textLabel).toBe('rocketLaunch');

    editor.getSuggestController().dispose();
  });

  it('re-queries incomplete providers while reusing complete items and supports lazy resolveCompletionItem', async () => {
    const buffer = new PieceTreeTextBuffer('f');
    const editor = new EditorView(container as unknown as HTMLElement, buffer, {
      languageId: 'typescript',
      suggest: { wordBasedSuggestions: false, quickSuggestionsDelay: 0 }
    });
    editor.setSelection(new Selection(1, 2, 1, 2));

    const contextsSeen: ICompletionContext[] = [];
    let completeCalls = 0;

    editor.registerCompletionProvider({
      provideCompletionItems() {
        completeCalls++;
        return {
          incomplete: false,
          suggestions: [{ label: 'fetchData', kind: CompletionItemKind.Function }]
        };
      }
    });

    editor.registerCompletionProvider({
      provideCompletionItems(_buf, _pos, ctx) {
        contextsSeen.push(ctx);
        return {
          incomplete: true,
          suggestions: [
            { label: 'filterMap', kind: CompletionItemKind.Method },
            { label: 'findIndex', kind: CompletionItemKind.Method }
          ]
        };
      },
      async resolveCompletionItem(item) {
        return {
          ...item,
          detail: 'Resolved detail',
          documentation: 'Resolved documentation'
        };
      }
    });

    editor.triggerSuggest();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(completeCalls).toBe(1);
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    // Move focus to items[1] ("filterMap") from the incomplete provider -> triggers lazy resolve
    editor.getSuggestController().widget?.selectNext();
    await flushMicrotasks();
    await flushMicrotasks();
    expect(editor.getSuggestController().model.completionModel?.items[1].completion.detail).toBe(
      'Resolved detail'
    );

    // Typing "i" triggers TriggerForIncompleteCompletions on incomplete provider only
    editor.typeText('i');
    await flushMicrotasks();

    expect(completeCalls).toBe(1);
    expect(contextsSeen.some(c => c.triggerKind === CompletionTriggerKind.TriggerForIncompleteCompletions)).toBe(true);
    const labels = editor.getSuggestController().model.completionModel!.items.map(i => i.textLabel);
    expect(labels).toEqual(['filterMap', 'findIndex']);

    editor.getSuggestController().dispose();
  });

  it('pauses auto-trigger during IME composition and triggers on compositionend', async () => {
    const buffer = new PieceTreeTextBuffer('const consoleLog = 1;\n');
    const editor = new EditorView(container as unknown as HTMLElement, buffer, {
      languageId: 'javascript',
      suggest: { wordBasedSuggestions: true, quickSuggestionsDelay: 0 }
    });
    editor.setSelection(new Selection(2, 1, 2, 1));

    const inputCtrl = (editor as any).inputController;
    inputCtrl.textArea.dispatchEvent({ type: 'compositionstart' });
    editor.typeText('con');
    await flushMicrotasks();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(false);

    inputCtrl.textArea.dispatchEvent({ type: 'compositionend', data: '' });
    await flushMicrotasks();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);
    expect(editor.getSuggestController().model.completionModel?.items.map(i => i.textLabel)).toEqual([
      'consoleLog',
      'const'
    ]);

    editor.getSuggestController().dispose();
  });

  it('uses WordCompletionProvider only as fallback when language provider returns no results (VS Code orderedGroups)', async () => {
    const buffer = new PieceTreeTextBuffer('const localWordValue = 1;\n');
    const editor = new EditorView(container as unknown as HTMLElement, buffer, {
      languageId: 'typescript',
      suggest: { wordBasedSuggestions: true, quickSuggestionsDelay: 0 }
    });
    editor.setSelection(new Selection(2, 1, 2, 1));

    let returnFromLsp = true;
    editor.registerCompletionProvider(
      {
        provideCompletionItems() {
          return returnFromLsp
            ? [{ label: 'localLspSymbol', kind: CompletionItemKind.Variable }]
            : [];
        }
      },
      'typescript'
    );

    editor.typeText('loc');
    await flushMicrotasks();

    // LSP returned a result -> WordCompletionProvider (*) must NOT pollute suggestions
    const lspLabels = editor.getSuggestController().model.completionModel!.items.map(i => i.textLabel);
    expect(lspLabels).toEqual(['localLspSymbol']);

    // When LSP returns empty -> WordCompletionProvider fallback runs
    returnFromLsp = false;
    editor.triggerSuggest();
    await flushMicrotasks();

    const fallbackLabels = editor.getSuggestController().model.completionModel!.items.map(i => i.textLabel);
    expect(fallbackLabels).toEqual(['localWordValue']);

    editor.getSuggestController().dispose();
  });

  it('accepts completion with additionalTextEdits + snippet tab-stops and reverts cleanly in single undo()/redo() under wordWrap', async () => {
    const buffer = new PieceTreeTextBuffer('const x = 1;\n  myf');
    const editor = new EditorView(container as unknown as HTMLElement, buffer, {
      languageId: 'typescript',
      wordWrap: 'on',
      suggest: { wordBasedSuggestions: false, quickSuggestionsDelay: 0 }
    });
    editor.setSelection(new Selection(2, 6, 2, 6));

    editor.registerCompletionProvider({
      provideCompletionItems() {
        return [
          {
            label: 'myFunc',
            kind: CompletionItemKind.Snippet,
            insertText: 'myFunc(${1:arg}) {\n\t$0\n}',
            insertTextRules: InsertTextRule.InsertAsSnippet,
            range: new Range(2, 3, 2, 6),
            additionalTextEdits: [
              {
                range: new Range(1, 1, 1, 1),
                text: "import { myFunc } from './lib';\n"
              }
            ]
          }
        ];
      }
    });

    editor.triggerSuggest();
    await flushMicrotasks();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    // Accept via Android Gboard Enter (onEnter -> handleEnter)
    const inputCtrl = (editor as any).inputController;
    let enterPrevented = false;
    inputCtrl.textArea.dispatchEvent({
      type: 'beforeinput',
      inputType: 'insertLineBreak',
      preventDefault: () => {
        enterPrevented = true;
      }
    });
    expect(enterPrevented).toBe(true);

    expect(buffer.getText()).toBe(
      "import { myFunc } from './lib';\nconst x = 1;\n  myFunc(arg) {\n    \n  }"
    );
    expect(editor.getSuggestController().isInSnippet).toBe(true);

    // Placeholder $1 ("arg") is selected; Tab jumps to $0 and exits snippet session
    editor.handleKey('TAB');
    expect(editor.getSuggestController().isInSnippet).toBe(false);

    // Single undo reverts BOTH completion snippet and additionalTextEdit import!
    expect(editor.undo()).toBe(true);
    expect(buffer.getText()).toBe('const x = 1;\n  myf');

    // Single redo restores BOTH!
    expect(editor.redo()).toBe(true);
    expect(buffer.getText()).toBe(
      "import { myFunc } from './lib';\nconst x = 1;\n  myFunc(arg) {\n    \n  }"
    );

    editor.getSuggestController().dispose();
  });

  it('commits focused suggestion on commitCharacters and applies lazy additionalTextEdits after resolve', async () => {
    const buffer = new PieceTreeTextBuffer('const x = 1;\ncon');
    const editor = new EditorView(container as unknown as HTMLElement, buffer, {
      languageId: 'typescript',
      suggest: { wordBasedSuggestions: false, quickSuggestionsDelay: 0 }
    });
    editor.setSelection(new Selection(2, 4, 2, 4));

    let resolveEditGate: (() => void) | undefined;
    editor.registerCompletionProvider(
      {
        provideCompletionItems() {
          return [
            {
              label: 'console',
              kind: CompletionItemKind.Variable,
              commitCharacters: ['.'],
              range: new Range(2, 1, 2, 4)
            }
          ];
        },
        resolveCompletionItem(item) {
          return new Promise(resolve => {
            resolveEditGate = () =>
              resolve({
                ...item,
                additionalTextEdits: [
                  { range: new Range(1, 1, 1, 1), text: '// resolved\n' }
                ]
              });
          });
        }
      },
      'typescript'
    );

    editor.triggerSuggest();
    await flushMicrotasks();
    expect(editor.getSuggestController().isSuggestWidgetVisible).toBe(true);

    // Typing commit character "." accepts "console" AND inserts "."
    editor.typeText('.');
    expect(buffer.getText()).toBe('const x = 1;\nconsole.');

    // Complete async resolve -> applies lazy additionalTextEdits
    resolveEditGate?.();
    await flushMicrotasks();
    expect(buffer.getText()).toBe('// resolved\nconst x = 1;\nconsole.');

    editor.getSuggestController().dispose();
  });
});
