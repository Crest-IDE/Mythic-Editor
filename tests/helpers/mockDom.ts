/**
 * Shared headless DOM mock with deterministic mutation telemetry counters.
 * Lets performance tests assert exact DOM allocation & mutation budgets
 * without depending on noisy CPU wall-clock timing.
 */

export interface DomTelemetry {
  creates: number;
  textCreates: number;
  fragmentCreates: number;
  appendCalls: number;
  removeCalls: number;
  replaceChildrenCalls: number;
  styleWrites: number;
  reset(): void;
}

export function createDomTelemetry(): DomTelemetry {
  return {
    creates: 0,
    textCreates: 0,
    fragmentCreates: 0,
    appendCalls: 0,
    removeCalls: 0,
    replaceChildrenCalls: 0,
    styleWrites: 0,
    reset() {
      this.creates = 0;
      this.textCreates = 0;
      this.fragmentCreates = 0;
      this.appendCalls = 0;
      this.removeCalls = 0;
      this.replaceChildrenCalls = 0;
      this.styleWrites = 0;
    }
  };
}

export class MockClassList {
  private readonly classes = new Set<string>();

  add(...tokens: string[]): void {
    for (const token of tokens) {
      if (token) this.classes.add(token);
    }
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) {
      this.classes.delete(token);
    }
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

  contains(token: string): boolean {
    return this.classes.has(token);
  }
}

export class MockNode {
  childNodes: MockNode[] = [];
  parentNode: MockNode | null = null;
  textContent = '';
  protected readonly _telemetry?: DomTelemetry;

  constructor(telemetry?: DomTelemetry) {
    this._telemetry = telemetry;
  }

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null;
  }

  get parentElement(): MockElement | null {
    return this.parentNode instanceof MockElement ? this.parentNode : null;
  }

  appendChild<T extends MockNode>(child: T): T {
    if (this._telemetry) this._telemetry.appendCalls++;
    if ((child as unknown as MockDocumentFragment).isFragment) {
      for (const fc of [...child.childNodes]) {
        this.appendChild(fc);
      }
      child.childNodes = [];
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends MockNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      if (this._telemetry) this._telemetry.removeCalls++;
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...newChildren: MockNode[]): void {
    if (this._telemetry) this._telemetry.replaceChildrenCalls++;
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    for (const c of newChildren) {
      if ((c as unknown as MockDocumentFragment).isFragment) {
        for (const fc of c.childNodes) {
          fc.parentNode = this;
          this.childNodes.push(fc);
        }
        c.childNodes = [];
      } else {
        c.parentNode = this;
        this.childNodes.push(c);
      }
    }
  }

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 320, height: 480 };
  }

  setAttribute(_name: string, _value: string): void {}
  removeAttribute(_name: string): void {}
  getAttribute(_name: string): string | null {
    return null;
  }
  closest(_selector: string): MockElement | null {
    return null;
  }
  addEventListener(_type: string, _listener: unknown): void {}
  removeEventListener(_type: string, _listener: unknown): void {}
  focus(): void {}
  blur(): void {}
}

export class MockElement extends MockNode {
  tagName: string;
  className = '';
  style: Record<string, string>;
  clientWidth = 320;
  clientHeight = 480;
  scrollTop = 0;
  scrollLeft = 0;
  scrollWidth = 320;
  scrollHeight = 480;
  readOnly = false;
  value = '';
  classList = new MockClassList();
  private readonly listeners = new Map<string, Array<(e: unknown) => void>>();

  constructor(tagName: string = 'div', telemetry?: DomTelemetry) {
    super(telemetry);
    this.tagName = tagName.toUpperCase();
    const rawStyle: Record<string, string> = {};
    this.style = telemetry
      ? new Proxy(rawStyle, {
          set(target, prop, value) {
            if (typeof prop === 'string' && target[prop] !== value) {
              telemetry.styleWrites++;
            }
            target[prop as string] = String(value);
            return true;
          }
        })
      : rawStyle;
  }

  override getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
  }

  override addEventListener(type: string, listener: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }

  override removeEventListener(type: string, listener: (e: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(listener);
    if (idx !== -1) arr.splice(idx, 1);
  }

  dispatchEvent(event: { type: string; [key: string]: unknown }): void {
    const arr = this.listeners.get(event.type);
    if (!arr) return;
    for (const fn of [...arr]) {
      fn(event);
    }
  }
}

export class MockDocumentFragment extends MockNode {
  readonly isFragment = true;
}

export function setupMockDom(options?: { width?: number; height?: number }): {
  telemetry: DomTelemetry;
  createMount(): MockElement;
} {
  const telemetry = createDomTelemetry();
  const width = options?.width ?? 320;
  const height = options?.height ?? 480;

  const body = new MockElement('body', telemetry);
  body.clientWidth = width;
  body.clientHeight = height;

  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => {
      telemetry.creates++;
      const el = new MockElement(tag, telemetry);
      el.clientWidth = width;
      el.clientHeight = height;
      return el;
    },
    createTextNode: (text: string) => {
      telemetry.textCreates++;
      const node = new MockNode(telemetry);
      node.textContent = text;
      return node;
    },
    createDocumentFragment: () => {
      telemetry.fragmentCreates++;
      return new MockDocumentFragment(telemetry);
    },
    body
  };

  (globalThis as Record<string, unknown>).window = {
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  return {
    telemetry,
    createMount: () => {
      const mount = new MockElement('div', telemetry);
      mount.clientWidth = width;
      mount.clientHeight = height;
      return mount;
    }
  };
}
