/**
 * Mythic Editor - Cancellation Token & Lightweight Event Emitter
 *
 * Grounded in VS Code:
 * - vs/base/common/cancellation.ts
 * - vs/base/common/lifecycle.ts
 */

export interface IDisposable {
  dispose(): void;
}

export function toDisposable(fn: () => void): IDisposable {
  let disposed = false;
  return {
    dispose(): void {
      if (!disposed) {
        disposed = true;
        fn();
      }
    }
  };
}

export class DisposableStore implements IDisposable {
  private readonly _items = new Set<IDisposable>();
  private _isDisposed = false;

  add<T extends IDisposable>(item: T): T {
    if (this._isDisposed) {
      item.dispose();
    } else {
      this._items.add(item);
    }
    return item;
  }

  clear(): void {
    for (const item of this._items) {
      item.dispose();
    }
    this._items.clear();
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    this.clear();
  }
}

export type EventListener<T> = (event: T) => void;
export type Event<T> = (listener: EventListener<T>) => IDisposable;

/**
 * Lightweight zero-dependency typed event emitter.
 */
export class SimpleEmitter<T> implements IDisposable {
  private readonly _listeners = new Set<EventListener<T>>();
  private _disposed = false;

  readonly event: Event<T> = (listener: EventListener<T>): IDisposable => {
    if (this._disposed) {
      return { dispose: () => {} };
    }
    this._listeners.add(listener);
    return toDisposable(() => {
      this._listeners.delete(listener);
    });
  };

  fire(value: T): void {
    if (this._disposed || this._listeners.size === 0) {
      return;
    }
    for (const listener of Array.from(this._listeners)) {
      listener(value);
    }
  }

  dispose(): void {
    this._disposed = true;
    this._listeners.clear();
  }
}

export interface ICancellationToken {
  readonly isCancellationRequested: boolean;
  readonly onCancellationRequested: (listener: () => void) => IDisposable;
}

const shortcutEvent = (callback: () => void): IDisposable => {
  const handle = setTimeout(callback, 0);
  return toDisposable(() => clearTimeout(handle));
};

const noopEvent = (_listener: () => void): IDisposable => ({ dispose: () => {} });

export const CancellationToken = {
  None: Object.freeze<ICancellationToken>({
    isCancellationRequested: false,
    onCancellationRequested: noopEvent
  }),
  Cancelled: Object.freeze<ICancellationToken>({
    isCancellationRequested: true,
    onCancellationRequested: shortcutEvent
  })
};

class MutableToken implements ICancellationToken {
  private _isCancelled = false;
  private _emitter: SimpleEmitter<void> | null = null;

  get isCancellationRequested(): boolean {
    return this._isCancelled;
  }

  get onCancellationRequested(): (listener: () => void) => IDisposable {
    if (this._isCancelled) {
      return shortcutEvent;
    }
    if (!this._emitter) {
      this._emitter = new SimpleEmitter<void>();
    }
    return this._emitter.event;
  }

  cancel(): void {
    if (!this._isCancelled) {
      this._isCancelled = true;
      if (this._emitter) {
        this._emitter.fire(undefined);
        this._emitter.dispose();
        this._emitter = null;
      }
    }
  }

  dispose(): void {
    if (this._emitter) {
      this._emitter.dispose();
      this._emitter = null;
    }
  }
}

export class CancellationTokenSource implements IDisposable {
  private _token?: ICancellationToken;
  private _parentListener?: IDisposable;

  constructor(parent?: ICancellationToken) {
    if (parent) {
      if (parent.isCancellationRequested) {
        this._token = CancellationToken.Cancelled;
      } else {
        this._parentListener = parent.onCancellationRequested(() => this.cancel());
      }
    }
  }

  get token(): ICancellationToken {
    if (!this._token) {
      this._token = new MutableToken();
    }
    return this._token;
  }

  cancel(): void {
    if (!this._token) {
      this._token = CancellationToken.Cancelled;
    } else if (this._token instanceof MutableToken) {
      this._token.cancel();
    }
  }

  dispose(cancel = false): void {
    if (cancel) {
      this.cancel();
    }
    this._parentListener?.dispose();
    this._parentListener = undefined;
    if (this._token instanceof MutableToken) {
      this._token.dispose();
    }
  }
}
