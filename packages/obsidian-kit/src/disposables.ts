// oxlint-disable max-params -- the wrappers keep the parameter lists of Obsidian's register APIs

import type { KeymapEventListener, Modifier, Scope } from "obsidian";

export function disposable(dispose: () => void): Disposable {
  return { [Symbol.dispose]: dispose };
}

export function registerKeymap(
  scope: Scope,
  modifiers: Modifier[] | null,
  key: string | null,
  func: KeymapEventListener,
): Disposable {
  const handler = scope.register(modifiers, key, func);
  return disposable(() => scope.unregister(handler));
}

export function registerDomEvent<K extends keyof WindowEventMap>(
  el: Window,
  type: K,
  callback: (this: HTMLElement, ev: WindowEventMap[K]) => unknown,
  options?: boolean | AddEventListenerOptions,
): Disposable;
export function registerDomEvent<K extends keyof DocumentEventMap>(
  el: Document,
  type: K,
  callback: (this: HTMLElement, ev: DocumentEventMap[K]) => unknown,
  options?: boolean | AddEventListenerOptions,
): Disposable;
export function registerDomEvent<K extends keyof HTMLElementEventMap>(
  el: HTMLElement,
  type: K,
  callback: (this: HTMLElement, ev: HTMLElementEventMap[K]) => unknown,
  options?: boolean | AddEventListenerOptions,
): Disposable;
export function registerDomEvent(
  el: Window | Document | HTMLElement,
  type: string,
  callback: (this: HTMLElement, ev: Event) => unknown,
  options?: boolean | AddEventListenerOptions,
): Disposable {
  el.addEventListener(type, callback, options);
  return disposable(() => el.removeEventListener(type, callback, options));
}

export function registerMigratingWindowEvent<K extends keyof WindowEventMap>(
  el: HTMLElement,
  type: K,
  callback: (this: HTMLElement, ev: WindowEventMap[K]) => unknown,
): Disposable {
  let event = registerDomEvent(el.win, type, callback);
  const stopMigration = el.onWindowMigrated((win) => {
    event[Symbol.dispose]();
    event = registerDomEvent(win, type, callback);
  });
  return disposable(() => {
    stopMigration();
    event[Symbol.dispose]();
  });
}

export class DisposableAbortController
  extends AbortController
  implements Disposable
{
  [Symbol.dispose]() {
    this.abort(new DOMException("Disposed", "AbortError"));
  }
}
