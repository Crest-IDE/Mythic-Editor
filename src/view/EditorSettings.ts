/**
 * Mythic Editor - Editor settings schema
 *
 * Single authoritative, machine-readable definitions for the user-facing
 * editor settings that already exist in IEditorOptions (see ./EditorView).
 * Mythic owns these definitions (ids, types, defaults, valid values);
 * hosts such as Crest IDE own presentation and persistence and consume
 * this schema to build their Settings UI. EditorView's constructor
 * fallbacks read their defaults from here so the schema cannot silently
 * drift from engine behavior; consistency tests pin the rest.
 *
 * Scope is declarative metadata only in this phase: 'language' marks
 * settings that are meaningful per language (hosts may resolve overrides
 * per language before applying them); the engine itself still applies a
 * single flat options object per editor instance.
 *
 * Deliberately excluded (cannot yet be represented accurately):
 * - editor.lineHeight: unset means "auto" (~1.5x font size, computed in
 *   FontMetrics.measure); the engine has no literal default to record.
 * - editor.lineNumbers function form: not JSON-serializable (enum covers
 *   on/off/relative/interval only).
 * - Scrollbar family, occurrence-highlight toggle, cursor-blinking modes:
 *   behaviors exist but have no IEditorOptions surface yet.
 */

import type { ISuggestOptions } from '../core/suggest/CompletionTypes';
import { WrappingIndent } from '../core/model/LineBreaksComputer';

export type EditorSettingType = 'boolean' | 'int' | 'number' | 'string' | 'enum';

export type EditorSettingScope = 'application' | 'language';

export interface EditorSettingDefinition {
  readonly id: string;
  readonly type: EditorSettingType;
  readonly default: boolean | number | string;
  readonly description: string;
  readonly category: string;
  readonly scope: EditorSettingScope;
  /** Allowed values for type 'enum'. */
  readonly options?: readonly string[];
  /** Inclusive range for type 'int' | 'number'. */
  readonly min?: number;
  readonly max?: number;
}

const TEXT_EDITOR = 'Text Editor';
const SUGGESTIONS = 'Suggestions';

export const EDITOR_SETTING_DEFINITIONS: readonly EditorSettingDefinition[] = [
  // --- Typography ---
  {
    id: 'editor.fontSize',
    type: 'int',
    default: 14,
    min: 1,
    max: 100,
    description: 'Controls the font size in pixels for the editor.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  {
    id: 'editor.fontFamily',
    type: 'string',
    default: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    description: 'Controls the font family used by the editor.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  // --- Indentation ---
  {
    id: 'editor.tabSize',
    type: 'int',
    default: 4,
    min: 1,
    max: 32,
    description: 'The number of spaces a tab is equal to. Resolution: explicit setting, then indentation detection when applicable (seeded by the language tab size), then the language tab size, then 4.',
    category: TEXT_EDITOR,
    scope: 'language',
  },
  {
    id: 'editor.indentSize',
    type: 'int',
    default: 4,
    min: 1,
    max: 32,
    description: 'Controls the indentation size in spaces. Defaults to tabSize when unset.',
    category: TEXT_EDITOR,
    scope: 'language',
  },
  {
    id: 'editor.detectIndentation',
    type: 'boolean',
    default: true,
    description: 'Controls whether indentation is detected from the document content when tabSize/indentSize are not set explicitly.',
    category: TEXT_EDITOR,
    scope: 'language',
  },
  // --- Wrapping ---
  {
    id: 'editor.wordWrap',
    type: 'enum',
    default: 'off',
    options: ['off', 'on', 'wordWrapColumn', 'bounded'],
    description: 'Controls how lines should wrap in the editor.',
    category: TEXT_EDITOR,
    scope: 'language',
  },
  {
    id: 'editor.wordWrapColumn',
    type: 'int',
    default: 80,
    min: 1,
    max: 1000,
    description: 'Controls the wrapping column for wordWrap modes wordWrapColumn and bounded.',
    category: TEXT_EDITOR,
    scope: 'language',
  },
  {
    id: 'editor.wrappingIndent',
    type: 'enum',
    default: 'same',
    options: ['none', 'same', 'indent', 'deepIndent'],
    description: 'Controls indentation of wrapped lines.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  {
    id: 'editor.wordBreak',
    type: 'enum',
    default: 'normal',
    options: ['normal', 'keepAll'],
    description: 'Controls word breaking for wrapped lines.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  // --- Line numbers, highlights, guides ---
  {
    id: 'editor.lineNumbers',
    type: 'enum',
    default: 'on',
    options: ['on', 'off', 'relative', 'interval'],
    description: 'Controls the display of line numbers on the left margin of the editor.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  {
    id: 'editor.renderLineHighlight',
    type: 'enum',
    default: 'all',
    options: ['all', 'line', 'gutter', 'none'],
    description: 'Controls rendering of the current line highlight.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  {
    id: 'editor.guides.indentation',
    type: 'boolean',
    default: true,
    description: 'Controls whether indentation guides are rendered.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  {
    id: 'editor.guides.highlightActiveIndentation',
    type: 'boolean',
    default: true,
    description: 'Controls whether the active indentation guide is highlighted. Intentionally exposes only boolean values; the engine API also supports \'always\'.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  // --- Folding and brackets ---
  {
    id: 'editor.folding',
    type: 'boolean',
    default: true,
    description: 'Controls whether code folding is enabled in the editor.',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  {
    id: 'editor.matchBrackets',
    type: 'enum',
    default: 'always',
    options: ['always', 'near', 'never'],
    description: 'Controls whether bracket pair matching and highlighting are enabled. Exposes string values; the engine also accepts boolean aliases (true = always, false = never).',
    category: TEXT_EDITOR,
    scope: 'application',
  },
  // --- Suggestions ---
  {
    id: 'editor.suggest.enabled',
    type: 'boolean',
    default: true,
    description: 'Controls whether suggestions are enabled.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.quickSuggestions',
    type: 'boolean',
    default: true,
    description: 'Controls whether suggestions are triggered automatically while typing.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.quickSuggestionsDelay',
    type: 'int',
    default: 10,
    min: 0,
    max: 5000,
    description: 'Controls the delay in milliseconds after which quick suggestions are triggered while typing.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.wordBasedSuggestions',
    type: 'boolean',
    default: true,
    description: 'Controls whether words from the document are offered as suggestions.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.acceptSuggestionOnEnter',
    type: 'enum',
    default: 'on',
    options: ['on', 'smart', 'off'],
    description: 'Controls whether a suggestion is accepted when pressing Enter.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.acceptSuggestionOnCommitCharacter',
    type: 'boolean',
    default: true,
    description: 'Controls whether a suggestion is accepted on commit characters.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.insertMode',
    type: 'enum',
    default: 'insert',
    options: ['insert', 'replace'],
    description: 'Controls whether suggestions insert or replace the current word.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.snippetSuggestions',
    type: 'enum',
    default: 'inline',
    options: ['top', 'bottom', 'inline', 'none'],
    description: 'Controls where snippet suggestions are shown in the suggestion list.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.suggestMemory',
    type: 'enum',
    default: 'first',
    options: ['first', 'recentlyUsed', 'recentlyUsedByPrefix'],
    description: 'Controls how previously accepted suggestions are remembered and ranked.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.filterGraceful',
    type: 'boolean',
    default: true,
    description: 'Controls graceful fuzzy filtering of suggestion items.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.matchOnWordStartOnly',
    type: 'boolean',
    default: true,
    description: 'Controls whether suggestions only match at the start of a word.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.localityBonus',
    type: 'boolean',
    default: false,
    description: 'Controls whether suggestions close to the cursor get a locality ranking bonus.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.reopenOnDelete',
    type: 'boolean',
    default: false,
    description: 'Controls whether the suggestion widget reopens after deleting a character.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.snippetsPreventQuickSuggestions',
    type: 'boolean',
    default: false,
    description: 'Controls whether quick suggestions are prevented while inside a snippet.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.showIcons',
    type: 'boolean',
    default: true,
    description: 'Controls whether icons are shown in the suggestion widget.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.showInlineDetails',
    type: 'boolean',
    default: true,
    description: 'Controls whether inline details are shown in the suggestion widget.',
    category: SUGGESTIONS,
    scope: 'application',
  },
  {
    id: 'editor.suggest.showStatusBar',
    type: 'boolean',
    default: true,
    description: 'Controls whether the suggestion widget status bar is shown.',
    category: SUGGESTIONS,
    scope: 'application',
  },
];

/**
 * Public setting names for editor.wrappingIndent mapped to the engine's
 * numeric WrappingIndent enum. This is the single conversion point: JSON
 * hosts use the string names, the engine stores the enum.
 */
export const WRAPPING_INDENT_BY_SETTING: Readonly<Record<string, WrappingIndent>> = {
  none: WrappingIndent.None,
  same: WrappingIndent.Same,
  indent: WrappingIndent.Indent,
  deepIndent: WrappingIndent.DeepIndent,
};

export function wrappingIndentFromSetting(value: string): WrappingIndent {
  const mapped = WRAPPING_INDENT_BY_SETTING[value];
  if (mapped === undefined) {
    throw new Error(`Unknown wrappingIndent setting: ${value}`);
  }
  return mapped;
}

export function wrappingIndentToSetting(value: WrappingIndent): string {
  for (const [name, setting] of Object.entries(WRAPPING_INDENT_BY_SETTING)) {
    if (setting === value) {
      return name;
    }
  }
  throw new Error(`Unknown WrappingIndent value: ${value}`);
}

/**
 * Default suggest options derived directly from EDITOR_SETTING_DEFINITIONS
 * (ids with the `editor.suggest.` prefix stripped) — no second literal list.
 */
export const DEFAULT_SUGGEST_OPTIONS: ISuggestOptions = (() => {
  const defaults: Record<string, unknown> = {};
  for (const definition of EDITOR_SETTING_DEFINITIONS) {
    if (definition.id.startsWith('editor.suggest.')) {
      defaults[definition.id.slice('editor.suggest.'.length)] = definition.default;
    }
  }
  return defaults as ISuggestOptions;
})();

/**
 * Resolve user-provided suggest options over the schema defaults.
 * Explicit user values (including `false`/`0`) win; `undefined` entries do
 * not clobber defaults. All existing consumers treat resolved values
 * identically to their previous `??`/`!== false` fallbacks.
 */
export function resolveSuggestOptions(userOptions?: ISuggestOptions): ISuggestOptions {
  const resolved: Record<string, unknown> = { ...DEFAULT_SUGGEST_OPTIONS };
  if (userOptions) {
    for (const [key, value] of Object.entries(userOptions)) {
      if (value !== undefined) {
        resolved[key] = value;
      }
    }
  }
  return resolved as ISuggestOptions;
}

/**
 * Look up a setting's declared default. Used by EditorView's option
 * fallbacks so the schema stays the single source of default literals.
 * Throws on unknown ids (programmer error; ids are literals at call sites).
 */
export function getEditorSettingDefault<T>(id: string): T {
  const definition = EDITOR_SETTING_DEFINITIONS.find((d) => d.id === id);
  if (!definition) {
    throw new Error(`Unknown editor setting: ${id}`);
  }
  return definition.default as T;
}
