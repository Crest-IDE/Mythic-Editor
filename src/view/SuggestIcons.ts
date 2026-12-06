/**
 * Mythic Editor - VS Code Codicon-faithful Suggest Symbol Icons & Color Extractor
 *
 * Grounded in VS Code:
 * - vs/editor/common/languages.ts (CompletionItemKinds)
 * - vs/editor/contrib/symbolIcons/browser/symbolIcons.ts
 * - vs/editor/contrib/suggest/browser/suggestWidgetRenderer.ts (ColorExtractor)
 */

import { CompletionItemKind, ResolvedCompletionItem } from '../core/suggest/CompletionTypes';

export interface ISymbolIconSpec {
  readonly className: string;
  readonly paths: readonly string[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// Codicon 16x16 vector paths modeled after microsoft/vscode-codicons
const CUBE_PATHS: readonly string[] = [
  'M13.51 4l-5-3h-1l-5 3-.49.86v6l.49.85 5 3h1l5-3 .49-.85v-6L13.51 4zm-6 9.56l-4.5-2.7V5.7l4.5 2.45v5.41zM3.27 4.7l4.74-2.84 4.74 2.84-4.74 2.59L3.27 4.7zm9.74 6.16l-4.5 2.7V8.15l4.5-2.45v5.16z'
];

const VARIABLE_BOX_PATHS: readonly string[] = [
  'M2 5v6.5l.5.5h5l.5-.5V5l-.5-.5h-5L2 5zm1 .5h4v5H3v-5zm10.5-3h-5l-.5.5v1.5h1V3h4v5h-3v1h3.5l.5-.5V3l-.5-.5z'
];

const ICON_SPECS: Record<number, ISymbolIconSpec> = {
  [CompletionItemKind.Method]: {
    className: 'codicon-symbol-method',
    paths: CUBE_PATHS
  },
  [CompletionItemKind.Function]: {
    className: 'codicon-symbol-function',
    paths: CUBE_PATHS
  },
  [CompletionItemKind.Constructor]: {
    className: 'codicon-symbol-constructor',
    paths: CUBE_PATHS
  },
  [CompletionItemKind.Field]: {
    className: 'codicon-symbol-field',
    paths: [
      'M14.45 4.5l-5-2.5h-.9l-7 3.5L1 6.39v4.5l.55.9 5 2.5h.9l7-3.5.55-.9v-4.5l-.55-.89zm-8 8.64l-4.5-2.25V7.17l4.5 2v3.97zm.5-4.8L2.29 6.23 6.6 4.07l4.66 2.13-4.31 2.14zm7 1.5l-6.5 3.25V9.17l6.5-3.24v3.91z'
    ]
  },
  [CompletionItemKind.Variable]: {
    className: 'codicon-symbol-variable',
    paths: VARIABLE_BOX_PATHS
  },
  [CompletionItemKind.Class]: {
    className: 'codicon-symbol-class',
    paths: [
      'M11.34 9.71h.71l2.67-2.67v-.71L13.38 5h-.7l-1.82 1.81h-5V5.56l1.86-1.85V3L6.38 1.66h-.71L3 4.33v.71l1.33 1.34h.53v5.72l.5.5h2.5v1.34l.5.5h5l.5-.5v-2.67l-.5-.5h-5l-.5.5v.84h-2V7.81h5l1.84 1.9zm1.7-3.65l.62.62-1.97 1.97-.62-.62 1.97-1.97zm-4.18 5.28h4v1.67h-4v-1.67zM6 2.72l.62.62-1.97 1.97-.62-.62L6 2.72z'
    ]
  },
  [CompletionItemKind.Interface]: {
    className: 'codicon-symbol-interface',
    paths: [
      'M11.496 4a3.49 3.49 0 0 0-3.46 3h-3.1a2 2 0 1 0 0 1h3.1a3.498 3.498 0 1 0 3.46-4zm0 6a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5zM3 8.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2z'
    ]
  },
  [CompletionItemKind.Module]: {
    className: 'codicon-symbol-module',
    paths: [
      'M3 2L2 3v10l1 1h4v-1H3V3h4V2H3zm10 0H9v1h4v10H9v1h4l1-1V3l-1-1zm-2 4.5V6l-3-1.5L5 6v4l3 1.5L11 10V6.5zM8 5.56L9.88 6.5 8 7.44 6.12 6.5 8 5.56zM6 7.56l1.5.75v1.88L6 9.44V7.56zm2.5 2.63V8.31l1.5-.75v1.88l-1.5.75z'
    ]
  },
  [CompletionItemKind.Property]: {
    className: 'codicon-symbol-property',
    paths: [
      'M14.77 4.7a3.26 3.26 0 0 0-.29-.67l-.72-.22-2.06 2.06-1.36-1.36 2.06-2.06-.22-.72a3.41 3.41 0 0 0-4 4.76L2.07 12.6a1.16 1.16 0 0 0 0 1.64l.39.39a1.16 1.16 0 0 0 1.64 0l6.11-6.11a3.41 3.41 0 0 0 4.56-3.82zm-4.13 2.75l-.66-.17-6.59 6.6-.4-.39 6.6-6.59-.17-.66A2.41 2.41 0 0 1 11 2.86L9.28 4.59v.71l2.12 2.12h.71l1.73-1.73a2.41 2.41 0 0 1-3.2 1.76z'
    ]
  },
  [CompletionItemKind.Unit]: {
    className: 'codicon-symbol-unit',
    paths: [
      'M9.5 2L9 2.5v11l.5.5h3l.5-.5v-11L12.5 2h-3zm2.5 11h-2V11h1v-1h-1V8h1V7h-1V5h1V4h-1V3h2v10zM6.5 3h-3L3 3.5v9l.5.5h3L7 12.5v-9L6.5 3zM6 12H4V4h2v8z'
    ]
  },
  [CompletionItemKind.Value]: {
    className: 'codicon-symbol-value',
    paths: [
      'M14 2H6L5 3v3h1V3h8v7h-3v1h3l1-1V3l-1-1zM9.5 7h-7L2 7.5v5l.5.5h7l.5-.5v-5L9.5 7zM9 12H3V8h6v4z'
    ]
  },
  [CompletionItemKind.Enum]: {
    className: 'codicon-symbol-enum',
    paths: [
      'M14 2H6L5 3v3h1V3h8v7h-3v1h3l1-1V3l-1-1zM9.5 7h-7L2 7.5v5l.5.5h7l.5-.5v-5L9.5 7zM9 12H3V8h6v4zM4 9h4v1H4V9zm0 1.5h4v1H4v-1z'
    ]
  },
  [CompletionItemKind.Keyword]: {
    className: 'codicon-symbol-keyword',
    paths: [
      'M15 4h-4v1h4V4zm-1 3h-3v1h3V7zm-3 3h4v1h-4v-1zm4 3H1v1h14v-1zM6 9.5L4.5 11H2l-.5-.5V4L2 3h2.5L6 4.5v5zM5 5.2L4.2 4H2.5v6h1.7L5 8.8V5.2z'
    ]
  },
  [CompletionItemKind.Snippet]: {
    className: 'codicon-symbol-snippet',
    paths: [
      'M2.5 2l-.5.5V4h1V3h1V2H2.5zM6 2v1h2V2H6zm4 0v1h2V2h-2zm3 0v1h1v1h1V2.5L14.5 2H13zM2 6v2h1V6H2zm12 0v2h1V6h-1zM2 10v2.5l.5.5H4v-1H3v-2H2zm12 0v2h-1v1h1.5l.5-.5V10h-1zm-8 2v1h2v-1H6zm4 0v1h2v-1h-2z'
    ]
  },
  [CompletionItemKind.Color]: {
    className: 'codicon-symbol-color',
    paths: [
      'M8 1a7 7 0 0 0-7 7 7 7 0 0 0 7 7 1.5 1.5 0 0 0 1.5-1.5c0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H12a3 3 0 0 0 3-3c0-3.31-3.13-6-7-6zm-3.5 7a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm2-3a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm3 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm2 3a1 1 0 1 1 0-2 1 1 0 0 1 0 2z'
    ]
  },
  [CompletionItemKind.File]: {
    className: 'codicon-symbol-file',
    paths: [
      'M13.85 4.44l-3.28-3.3-.35-.14H2.5l-.5.5v13l.5.5h11l.5-.5V4.8l-.15-.36zM13 5h-3V2l3 3zM3 14V2h6v3.5l.5.5H13v8H3z'
    ]
  },
  [CompletionItemKind.Reference]: {
    className: 'codicon-symbol-reference',
    paths: [
      'M14 2H6L5 3v3h1V3h8v7h-3v1h3l1-1V3l-1-1zM9.5 7h-7L2 7.5v5l.5.5h7l.5-.5v-5L9.5 7zM9 12H3V8h6v4zM6.5 9.5L8 11l-1.5 1.5-.7-.7.8-.8-.8-.8.7-.7z'
    ]
  },
  [CompletionItemKind.Folder]: {
    className: 'codicon-symbol-folder',
    paths: [
      'M14.5 3H7.71l-.85-.85L6.51 2h-5l-.5.5v11l.5.5h13l.5-.5v-10L14.5 3zm-.51 10h-12V3h4.29l.86.85.35.15h6.5v9z'
    ]
  },
  [CompletionItemKind.Constant]: {
    className: 'codicon-symbol-constant',
    paths: [
      'M13.5 3h-11l-.5.5v9l.5.5h11l.5-.5v-9l-.5-.5zM13 12H3V4h10v8zM5 6h6v1H5V6zm0 3h6v1H5V9z'
    ]
  },
  [CompletionItemKind.Struct]: {
    className: 'codicon-symbol-struct',
    paths: [
      'M2 2v4l.5.5h3L6 6V2L5.5 1.5h-3L2 2zm1 .5h2v3H3v-3zM2 10v4l.5.5h3L6 14v-4l-.5-.5h-3L2 10zm1 .5h2v3H3v-3zM10 6v4l.5.5h3L14 10V6l-.5-.5h-3L10 6zm1 .5h2v3h-2v-3zM6 3.5h4.5v1H6v-1zm0 8h4.5v1H6v-1z'
    ]
  },
  [CompletionItemKind.Event]: {
    className: 'codicon-symbol-event',
    paths: [
      'M9.84 1.5H5.56L4.97 2.2L3 8.5L3.66 9.5H7L5.5 14.5L6.72 15L12.72 7.5L12.06 6.5H8.5L10.37 2.45L9.84 1.5zM8.3 7.5H10.7L7.3 11.75L8.25 8.5H4.97L6.3 2.5H8.85L7.1 6.35L8.3 7.5z'
    ]
  },
  [CompletionItemKind.Operator]: {
    className: 'codicon-symbol-operator',
    paths: [
      'M6 5h1v2h2v1H7v2H6V8H4V7h2V5zm4 2.5h4v1h-4v-1zm0 3h4v1h-4v-1zM2 2l-.5.5v11l.5.5h12l.5-.5v-11L14 2H2zm11.5 11h-11V3h11v10z'
    ]
  },
  [CompletionItemKind.TypeParameter]: {
    className: 'codicon-symbol-type-parameter',
    paths: [
      'M2 2l-.5.5v11l.5.5h12l.5-.5v-11L14 2H2zm11 11H3V3h10v10zM6 5h4v1H8.5v5h-1V6H6V5z'
    ]
  },
  [CompletionItemKind.Text]: {
    className: 'codicon-symbol-text',
    paths: [
      'M3 4h10v1.5H9V13H7V5.5H3V4zm0 8h3v1H3v-1zm7 0h3v1h-3v-1z'
    ]
  }
};

const CHEVRON_RIGHT_PATH =
  'M10.072 8.024L5.715 3.667l.618-.62L11 7.716v.618L6.333 13l-.618-.619 4.357-4.357z';

const CLOSE_PATH =
  'M8 8.707l3.646 3.647.708-.707L8.707 8l3.647-3.646-.707-.708L8 7.293 4.354 3.646l-.707.708L7.293 8l-3.646 3.646.707.708L8 8.707z';

function createSvgElement(paths: readonly string[], size: number = 16): HTMLElement {
  if (typeof document.createElementNS !== 'function') {
    const fallback = document.createElement('span');
    fallback.className = 'mythic-codicon-fallback';
    return fallback;
  }

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');

  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('clip-rule', 'evenodd');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }

  return svg as unknown as HTMLElement;
}

export function getSymbolIconSpec(kind: CompletionItemKind | undefined): ISymbolIconSpec {
  return ICON_SPECS[kind ?? CompletionItemKind.Text] ?? ICON_SPECS[CompletionItemKind.Text];
}

export function createSymbolIconElement(kind: CompletionItemKind | undefined): HTMLElement {
  const spec = getSymbolIconSpec(kind);
  const el = document.createElement('span');
  el.className = `mythic-suggest-icon codicon ${spec.className}`;
  el.setAttribute('aria-hidden', 'true');
  el.appendChild(createSvgElement(spec.paths, 16));
  return el;
}

export function createChevronRightIcon(): HTMLElement {
  return createSvgElement([CHEVRON_RIGHT_PATH], 14);
}

export function createCloseIcon(): HTMLElement {
  return createSvgElement([CLOSE_PATH], 14);
}

const COLOR_REGEX_RELAXED =
  /(#([\da-fA-F]{3}){1,2}|(rgb|hsl)a\(\s*(\d{1,3}%?\s*,\s*){3}(1|0?\.\d+)\)|(rgb|hsl)\(\s*\d{1,3}%?(\s*,\s*\d{1,3}%?){2}\s*\))/;
const COLOR_REGEX_STRICT = new RegExp(`^${COLOR_REGEX_RELAXED.source}$`, 'i');

export function extractColorFromCompletion(item: ResolvedCompletionItem): string | null {
  if (item.completion.kind !== CompletionItemKind.Color) {
    return null;
  }
  if (COLOR_REGEX_STRICT.test(item.textLabel)) {
    return item.textLabel;
  }
  if (item.completion.detail && COLOR_REGEX_STRICT.test(item.completion.detail)) {
    return item.completion.detail;
  }
  const doc = item.completion.documentation;
  if (doc) {
    const value = typeof doc === 'string' ? doc : doc.value;
    const match = COLOR_REGEX_RELAXED.exec(value);
    if (match && (match.index === 0 || match.index + match[0].length === value.length)) {
      return match[0];
    }
  }
  return null;
}
