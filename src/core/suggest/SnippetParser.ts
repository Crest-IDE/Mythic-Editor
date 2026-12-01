/**
 * Mythic Editor - TextMate Snippet Parser
 *
 * Ported from Microsoft VS Code (MIT License)
 * Reference: vs/editor/contrib/snippet/browser/snippetParser.ts
 */

const enum TokenType {
  Dollar,
  Colon,
  Comma,
  CurlyOpen,
  CurlyClose,
  Backslash,
  Forwardslash,
  Pipe,
  Int,
  VariableName,
  Format,
  Plus,
  Dash,
  QuestionMark,
  EOF
}

interface Token {
  type: TokenType;
  pos: number;
  len: number;
}

class Scanner {
  private static readonly _table: Record<number, TokenType> = {
    36: TokenType.Dollar, // $
    58: TokenType.Colon, // :
    44: TokenType.Comma, // ,
    123: TokenType.CurlyOpen, // {
    125: TokenType.CurlyClose, // }
    92: TokenType.Backslash, // \
    47: TokenType.Forwardslash, // /
    124: TokenType.Pipe, // |
    43: TokenType.Plus, // +
    45: TokenType.Dash, // -
    63: TokenType.QuestionMark // ?
  };

  static isDigitCharacter(ch: number): boolean {
    return ch >= 48 && ch <= 57;
  }

  static isVariableCharacter(ch: number): boolean {
    return ch === 95 || (ch >= 97 && ch <= 122) || (ch >= 65 && ch <= 90);
  }

  value = '';
  pos = 0;

  text(value: string): void {
    this.value = value;
    this.pos = 0;
  }

  tokenText(token: Token): string {
    return this.value.substring(token.pos, token.pos + token.len);
  }

  next(): Token {
    if (this.pos >= this.value.length) {
      return { type: TokenType.EOF, pos: this.pos, len: 0 };
    }

    const pos = this.pos;
    let len = 0;
    let ch = this.value.charCodeAt(pos);
    const staticType = Scanner._table[ch];
    if (typeof staticType === 'number') {
      this.pos += 1;
      return { type: staticType, pos, len: 1 };
    }

    if (Scanner.isDigitCharacter(ch)) {
      do {
        len += 1;
        ch = this.value.charCodeAt(pos + len);
      } while (Scanner.isDigitCharacter(ch));
      this.pos += len;
      return { type: TokenType.Int, pos, len };
    }

    if (Scanner.isVariableCharacter(ch)) {
      do {
        len += 1;
        ch = this.value.charCodeAt(pos + len);
      } while (Scanner.isVariableCharacter(ch) || Scanner.isDigitCharacter(ch));
      this.pos += len;
      return { type: TokenType.VariableName, pos, len };
    }

    do {
      len += 1;
      ch = this.value.charCodeAt(pos + len);
    } while (
      !Number.isNaN(ch) &&
      Scanner._table[ch] === undefined &&
      !Scanner.isDigitCharacter(ch) &&
      !Scanner.isVariableCharacter(ch)
    );

    this.pos += len;
    return { type: TokenType.Format, pos, len };
  }
}

export abstract class Marker {
  parent?: Marker;
  protected _children: Marker[] = [];

  get children(): readonly Marker[] {
    return this._children;
  }

  appendChild(child: Marker): this {
    if (child instanceof Text && this._children[this._children.length - 1] instanceof Text) {
      (this._children[this._children.length - 1] as Text).value += child.value;
    } else {
      child.parent = this;
      this._children.push(child);
    }
    return this;
  }

  replace(child: Marker, others: Marker[]): void {
    const { parent } = child;
    if (!parent) {
      return;
    }
    const idx = parent._children.indexOf(child);
    if (idx === -1) {
      return;
    }
    const newChildren = parent._children.slice(0);
    newChildren.splice(idx, 1, ...others);
    parent._children = newChildren;

    const fixParent = (children: readonly Marker[], p: Marker): void => {
      for (const c of children) {
        c.parent = p;
        fixParent(c.children, c);
      }
    };
    fixParent(others, parent);
  }

  toString(): string {
    return this._children.reduce((prev, cur) => prev + cur.toString(), '');
  }

  len(): number {
    return 0;
  }

  abstract clone(): Marker;
}

export class Text extends Marker {
  constructor(public value: string) {
    super();
  }

  override toString(): string {
    return this.value;
  }

  override len(): number {
    return this.value.length;
  }

  clone(): Text {
    return new Text(this.value);
  }
}

export class Choice extends Marker {
  readonly options: Text[] = [];

  override appendChild(marker: Marker): this {
    if (marker instanceof Text) {
      marker.parent = this;
      this.options.push(marker);
    }
    return this;
  }

  override toString(): string {
    return this.options[0]?.value ?? '';
  }

  override len(): number {
    return this.options[0]?.len() ?? 0;
  }

  clone(): Choice {
    const ret = new Choice();
    for (const option of this.options) {
      ret.appendChild(option.clone());
    }
    return ret;
  }
}

export class Placeholder extends Marker {
  static compareByIndex(a: Placeholder, b: Placeholder): number {
    if (a.index === b.index) {
      return 0;
    }
    if (a.isFinalTabstop) {
      return 1;
    }
    if (b.isFinalTabstop) {
      return -1;
    }
    return a.index - b.index;
  }

  constructor(readonly index: number) {
    super();
  }

  get isFinalTabstop(): boolean {
    return this.index === 0;
  }

  get choice(): Choice | undefined {
    return this._children.length === 1 && this._children[0] instanceof Choice
      ? this._children[0]
      : undefined;
  }

  clone(): Placeholder {
    const ret = new Placeholder(this.index);
    ret._children = this._children.map(c => {
      const cloned = c.clone();
      cloned.parent = ret;
      return cloned;
    });
    return ret;
  }
}

export class Variable extends Marker {
  constructor(readonly name: string) {
    super();
  }

  override toString(): string {
    return super.toString();
  }

  clone(): Variable {
    const ret = new Variable(this.name);
    ret._children = this._children.map(c => {
      const cloned = c.clone();
      cloned.parent = ret;
      return cloned;
    });
    return ret;
  }
}

function walkMarkers(markers: readonly Marker[], visitor: (marker: Marker) => boolean): void {
  const stack = [...markers];
  while (stack.length > 0) {
    const marker = stack.shift()!;
    const goDeep = visitor(marker);
    if (!goDeep) {
      break;
    }
    if (marker.children.length > 0) {
      stack.unshift(...marker.children);
    }
  }
}

export class TextmateSnippet extends Marker {
  private _placeholders?: Placeholder[];

  get placeholders(): Placeholder[] {
    if (!this._placeholders) {
      const all: Placeholder[] = [];
      this.walk(candidate => {
        if (candidate instanceof Placeholder) {
          all.push(candidate);
        }
        return true;
      });
      this._placeholders = all;
    }
    return this._placeholders;
  }

  offset(marker: Marker): number {
    let pos = 0;
    let found = false;
    this.walk(candidate => {
      if (candidate === marker) {
        found = true;
        return false;
      }
      pos += candidate.len();
      return true;
    });
    return found ? pos : -1;
  }

  fullLen(marker: Marker): number {
    let ret = 0;
    walkMarkers([marker], candidate => {
      ret += candidate.len();
      return true;
    });
    return ret;
  }

  override appendChild(child: Marker): this {
    this._placeholders = undefined;
    return super.appendChild(child);
  }

  override replace(child: Marker, others: Marker[]): void {
    this._placeholders = undefined;
    super.replace(child, others);
  }

  walk(visitor: (marker: Marker) => boolean): void {
    walkMarkers(this.children, visitor);
  }

  clone(): TextmateSnippet {
    const ret = new TextmateSnippet();
    ret._children = this._children.map(c => {
      const cloned = c.clone();
      cloned.parent = ret;
      return cloned;
    });
    return ret;
  }
}

export interface IParsedTabStop {
  index: number;
  offset: number;
  length: number;
  choices?: string[];
}

export interface IParsedSnippet {
  text: string;
  tabStops: IParsedTabStop[];
}

export class SnippetParser {
  static escape(value: string): string {
    return value.replace(/\$|}|\\/g, '\\$&');
  }

  static asInsertText(value: string): string {
    return new SnippetParser().parse(value).toString();
  }

  private _scanner = new Scanner();
  private _token: Token = { type: TokenType.EOF, pos: 0, len: 0 };

  parse(value: string, insertFinalTabstop = false, enforceFinalTabstop = false): TextmateSnippet {
    const snippet = new TextmateSnippet();
    this.parseFragment(value, snippet);
    this._ensureFinalTabstop(snippet, enforceFinalTabstop, insertFinalTabstop);
    return snippet;
  }

  parseToStops(value: string, insertFinalTabstop = true): IParsedSnippet {
    const snippet = this.parse(value, insertFinalTabstop, false);
    const text = snippet.toString();
    const placeholders = [...snippet.placeholders].sort((a, b) => {
      const cmp = Placeholder.compareByIndex(a, b);
      if (cmp !== 0) {
        return cmp;
      }
      return snippet.offset(a) - snippet.offset(b);
    });

    const tabStops: IParsedTabStop[] = placeholders.map(p => {
      const offset = snippet.offset(p);
      const length = snippet.fullLen(p);
      const choices = p.choice ? p.choice.options.map(o => o.value) : undefined;
      return { index: p.index, offset, length, choices };
    });

    return { text, tabStops };
  }

  parseFragment(value: string, snippet: TextmateSnippet): readonly Marker[] {
    const offset = snippet.children.length;
    this._scanner.text(value);
    this._token = this._scanner.next();
    while (this._parse(snippet)) {
      // parse until EOF
    }

    const placeholderDefaultValues = new Map<number, readonly Marker[] | undefined>();
    const incompletePlaceholders: Placeholder[] = [];

    snippet.walk(marker => {
      if (marker instanceof Placeholder) {
        if (marker.isFinalTabstop) {
          placeholderDefaultValues.set(0, undefined);
        } else if (!placeholderDefaultValues.has(marker.index) && marker.children.length > 0) {
          placeholderDefaultValues.set(marker.index, marker.children);
        } else {
          incompletePlaceholders.push(marker);
        }
      }
      return true;
    });

    const fillInIncompletePlaceholder = (placeholder: Placeholder, stack: Set<number>): void => {
      const defaultValues = placeholderDefaultValues.get(placeholder.index);
      if (!defaultValues) {
        return;
      }
      const clone = new Placeholder(placeholder.index);
      for (const child of defaultValues) {
        const newChild = child.clone();
        clone.appendChild(newChild);
        if (
          newChild instanceof Placeholder &&
          placeholderDefaultValues.has(newChild.index) &&
          !stack.has(newChild.index)
        ) {
          stack.add(newChild.index);
          fillInIncompletePlaceholder(newChild, stack);
          stack.delete(newChild.index);
        }
      }
      snippet.replace(placeholder, [clone]);
    };

    const stack = new Set<number>();
    for (const placeholder of incompletePlaceholders) {
      fillInIncompletePlaceholder(placeholder, stack);
    }

    return snippet.children.slice(offset);
  }

  private _ensureFinalTabstop(
    snippet: TextmateSnippet,
    enforceFinalTabstop: boolean,
    insertFinalTabstop: boolean
  ): void {
    if (enforceFinalTabstop || (insertFinalTabstop && snippet.placeholders.length > 0)) {
      const finalTabstop = snippet.placeholders.find(p => p.index === 0);
      if (!finalTabstop) {
        snippet.appendChild(new Placeholder(0));
      }
    }
  }

  private _accept(type?: TokenType): boolean;
  private _accept(type: TokenType | undefined, value: true): string;
  private _accept(type?: TokenType, value?: boolean): boolean | string {
    if (type === undefined || this._token.type === type) {
      const ret = !value ? true : this._scanner.tokenText(this._token);
      this._token = this._scanner.next();
      return ret;
    }
    return false;
  }

  private _backTo(token: Token): false {
    this._scanner.pos = token.pos + token.len;
    this._token = token;
    return false;
  }

  private _parse(marker: Marker): boolean {
    return (
      this._parseEscaped(marker) ||
      this._parseTabstopOrVariableName(marker) ||
      this._parseComplexPlaceholder(marker) ||
      this._parseComplexVariable(marker) ||
      this._parseAnything(marker)
    );
  }

  private _parseEscaped(marker: Marker): boolean {
    const slash = this._accept(TokenType.Backslash, true);
    if (slash) {
      const escaped =
        this._accept(TokenType.Dollar, true) ||
        this._accept(TokenType.CurlyClose, true) ||
        this._accept(TokenType.Backslash, true) ||
        slash;
      marker.appendChild(new Text(escaped));
      return true;
    }
    return false;
  }

  private _parseTabstopOrVariableName(parent: Marker): boolean {
    const token = this._token;
    let value = '';
    const match =
      this._accept(TokenType.Dollar) &&
      ((value = this._accept(TokenType.VariableName, true) || this._accept(TokenType.Int, true)),
      Boolean(value));

    if (!match) {
      return this._backTo(token);
    }

    parent.appendChild(/^\d+$/.test(value) ? new Placeholder(Number(value)) : new Variable(value));
    return true;
  }

  private _parseComplexPlaceholder(parent: Marker): boolean {
    const token = this._token;
    let index = '';
    const match =
      this._accept(TokenType.Dollar) &&
      this._accept(TokenType.CurlyOpen) &&
      ((index = this._accept(TokenType.Int, true)), Boolean(index));

    if (!match) {
      return this._backTo(token);
    }

    const placeholder = new Placeholder(Number(index));

    if (this._accept(TokenType.Colon)) {
      while (true) {
        if (this._accept(TokenType.CurlyClose)) {
          parent.appendChild(placeholder);
          return true;
        }
        if (this._parse(placeholder)) {
          continue;
        }
        parent.appendChild(new Text('${' + index + ':'));
        for (const child of placeholder.children) {
          parent.appendChild(child);
        }
        return true;
      }
    } else if (placeholder.index > 0 && this._accept(TokenType.Pipe)) {
      const choice = new Choice();
      while (true) {
        if (this._parseChoiceElement(choice)) {
          if (this._accept(TokenType.Comma)) {
            continue;
          }
          if (this._accept(TokenType.Pipe) && this._accept(TokenType.CurlyClose)) {
            placeholder.appendChild(choice);
            parent.appendChild(placeholder);
            return true;
          }
        }
        this._backTo(token);
        return false;
      }
    } else if (this._accept(TokenType.CurlyClose)) {
      parent.appendChild(placeholder);
      return true;
    }

    return this._backTo(token);
  }

  private _parseChoiceElement(parent: Choice): boolean {
    const token = this._token;
    const values: string[] = [];

    while (true) {
      if (this._token.type === TokenType.Comma || this._token.type === TokenType.Pipe) {
        break;
      }
      let value = this._accept(TokenType.Backslash, true);
      if (value) {
        value =
          this._accept(TokenType.Comma, true) ||
          this._accept(TokenType.Pipe, true) ||
          this._accept(TokenType.Backslash, true) ||
          value;
      } else {
        value = this._accept(undefined, true);
      }
      if (!value) {
        this._backTo(token);
        return false;
      }
      values.push(value);
    }

    if (values.length === 0) {
      this._backTo(token);
      return false;
    }

    parent.appendChild(new Text(values.join('')));
    return true;
  }

  private _parseComplexVariable(parent: Marker): boolean {
    const token = this._token;
    let name = '';
    const match =
      this._accept(TokenType.Dollar) &&
      this._accept(TokenType.CurlyOpen) &&
      ((name = this._accept(TokenType.VariableName, true)), Boolean(name));

    if (!match) {
      return this._backTo(token);
    }

    const variable = new Variable(name);
    if (this._accept(TokenType.Colon)) {
      while (true) {
        if (this._accept(TokenType.CurlyClose)) {
          parent.appendChild(variable);
          return true;
        }
        if (this._parse(variable)) {
          continue;
        }
        parent.appendChild(new Text('${' + name + ':'));
        for (const child of variable.children) {
          parent.appendChild(child);
        }
        return true;
      }
    } else if (this._accept(TokenType.CurlyClose)) {
      parent.appendChild(variable);
      return true;
    }

    return this._backTo(token);
  }

  private _parseAnything(marker: Marker): boolean {
    if (this._token.type !== TokenType.EOF) {
      marker.appendChild(new Text(this._scanner.tokenText(this._token)));
      this._token = this._scanner.next();
      return true;
    }
    return false;
  }
}

/**
 * Adjusts multiline snippet indentation so lines after line 0 inherit `lineIndent`
 * and leading tabs are normalized to `indentUnit` when spaces are configured.
 */
export function normalizeSnippetTemplateIndentation(
  template: string,
  lineIndent: string,
  indentUnit?: string,
  eol = '\n'
): string {
  const lines = template.split(/\r\n|\r|\n/);
  if (lines.length === 1 && !indentUnit) {
    return template;
  }
  const normalized = lines.map((line, index) => {
    let out = line;
    if (indentUnit && indentUnit !== '\t') {
      const tabMatch = out.match(/^\t+/);
      if (tabMatch) {
        out = indentUnit.repeat(tabMatch[0].length) + out.slice(tabMatch[0].length);
      }
    }
    if (index > 0 && lineIndent.length > 0 && out.length > 0) {
      out = lineIndent + out;
    }
    return out;
  });
  return normalized.join(eol);
}
