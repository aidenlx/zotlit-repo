/**
 * @typedef {{
 *   cls?: string | string[];
 *   text?: string | Node;
 *   attr?: Record<string, string | number | boolean | null>;
 *   title?: string;
 *   value?: string;
 *   type?: string;
 *   placeholder?: string;
 *   href?: string;
 *   parent?: Node;
 *   prepend?: boolean;
 * }} ElementInfo
 * @typedef {<K extends keyof HTMLElementTagNameMap>(
 *   tag: K,
 *   o?: ElementInfo | string,
 *   callback?: (el: HTMLElementTagNameMap[K]) => void,
 * ) => HTMLElementTagNameMap[K]} CreateEl
 * @typedef {(
 *   o?: ElementInfo | string,
 *   callback?: (el: HTMLDivElement) => void,
 * ) => HTMLDivElement} CreateDiv
 * @typedef {(
 *   o?: ElementInfo | string,
 *   callback?: (el: HTMLSpanElement) => void,
 * ) => HTMLSpanElement} CreateSpan
 * @typedef {(callback?: (el: DocumentFragment) => void) => DocumentFragment} CreateFragment
 * @typedef {{
 *   createEl?: CreateEl;
 *   createDiv?: CreateDiv;
 *   createSpan?: CreateSpan;
 *   createFragment?: CreateFragment;
 * }} ElementFactories
 */

/** @type {typeof globalThis & ElementFactories} */
const g = globalThis;

globalThis.window ??= globalThis;
globalThis.activeWindow ??= globalThis;
globalThis.activeDocument ??= globalThis.document;

// happy-dom runs no CSS animation.
if (typeof Element !== "undefined" && !("getAnimations" in Element.prototype))
  Object.assign(Element.prototype, { getAnimations: () => [] });

g.createEl ??= (tag, o, callback) => {
  const el = document.createElement(tag);
  /** @type {ElementInfo} */
  const info = typeof o === "string" ? { cls: o } : (o ?? {});
  if (info.cls !== undefined) {
    el.className = Array.isArray(info.cls) ? info.cls.join(" ") : info.cls;
  }
  if (info.text !== undefined) {
    if (typeof info.text === "string") el.textContent = info.text;
    else el.append(info.text);
  }
  if (info.attr) {
    for (const [name, value] of Object.entries(info.attr)) {
      if (value === null) el.removeAttribute(name);
      else el.setAttribute(name, String(value));
    }
  }
  if (info.title !== undefined) el.title = info.title;
  if (
    info.value !== undefined &&
    (el instanceof HTMLInputElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLOptionElement)
  ) {
    el.value = info.value;
  }
  if (info.type !== undefined && el instanceof HTMLInputElement) {
    el.type = info.type;
  }
  if (info.placeholder !== undefined && el instanceof HTMLInputElement) {
    el.placeholder = info.placeholder;
  }
  if (
    info.href !== undefined &&
    (el instanceof HTMLAnchorElement || el instanceof HTMLLinkElement)
  ) {
    el.href = info.href;
  }
  callback?.(el);
  if (info.parent) {
    if (info.prepend) info.parent.insertBefore(el, info.parent.firstChild);
    else info.parent.appendChild(el);
  }
  return el;
};
g.createDiv ??= (o, callback) => g.createEl("div", o, callback);
g.createSpan ??= (o, callback) =>
  typeof document === "undefined"
    ? { textContent: "" }
    : g.createEl("span", o, callback);
g.createFragment ??= (callback) => {
  const fragment = document.createDocumentFragment();
  callback?.(fragment);
  return fragment;
};

if (typeof Window !== "undefined") {
  /** @type {Window & ElementFactories} */
  const winProto = Window.prototype;
  winProto.createEl ??= g.createEl;
  winProto.createDiv ??= g.createDiv;
  winProto.createSpan ??= g.createSpan;
  winProto.createFragment ??= g.createFragment;
}

if (typeof Node !== "undefined") {
  /**
   * @type {Node & {
   *   win: Window & Record<string, unknown>;
   *   doc: Document;
   *   createEl?: (this: Node, tag: keyof HTMLElementTagNameMap, o?: ElementInfo | string, callback?: (el: HTMLElement) => void) => HTMLElement;
   *   createDiv?: (this: Node, o?: ElementInfo | string, callback?: (el: HTMLDivElement) => void) => HTMLDivElement;
   *   createSpan?: (this: Node, o?: ElementInfo | string, callback?: (el: HTMLSpanElement) => void) => HTMLSpanElement;
   *   setText?: (this: Node, val: string | Node) => void;
   * }}
   */
  const proto = Node.prototype;
  if (!Object.getOwnPropertyDescriptor(proto, "doc")) {
    Object.defineProperty(proto, "doc", {
      configurable: true,
      /** @this {Node} */
      get() {
        return this.ownerDocument ?? document;
      },
    });
  }
  if (!Object.getOwnPropertyDescriptor(proto, "win")) {
    Object.defineProperty(proto, "win", {
      configurable: true,
      /** @this {Node & { doc: Document }} */
      get() {
        return this.doc.defaultView ?? window;
      },
    });
  }
  proto.createEl ??= function (tag, o, callback) {
    /** @type {ElementInfo} */
    const info = typeof o === "string" ? { cls: o } : (o ?? {});
    return g.createEl(tag, { ...info, parent: this }, callback);
  };
  proto.createDiv ??= function (o, callback) {
    return proto.createEl.call(this, "div", o, callback);
  };
  proto.createSpan ??= function (o, callback) {
    return proto.createEl.call(this, "span", o, callback);
  };
  proto.setText ??= function (val) {
    if (typeof val === "string") this.textContent = val;
    else {
      this.textContent = "";
      this.append(val);
    }
  };
}

if (typeof Element !== "undefined") {
  /**
   * @type {Element & {
   *   addClass?: (this: Element, ...classes: string[]) => void;
   *   addClasses?: (this: Element, classes: string[]) => void;
   *   removeClass?: (this: Element, ...classes: string[]) => void;
   *   toggleClass?: (this: Element, classes: string | string[], value?: boolean) => void;
   *   hasClass?: (this: Element, cls: string) => boolean;
   *   empty?: (this: Element) => void;
   *   setAttr?: (this: Element, name: string, value: string | number | boolean | null) => void;
   * }}
   */
  const proto = Element.prototype;
  proto.addClass ??= function (...classes) {
    this.classList.add(...classes);
  };
  proto.addClasses ??= function (classes) {
    this.classList.add(...classes);
  };
  proto.removeClass ??= function (...classes) {
    this.classList.remove(...classes);
  };
  proto.toggleClass ??= function (classes, value) {
    for (const cls of Array.isArray(classes) ? classes : [classes])
      this.classList.toggle(cls, value);
  };
  proto.hasClass ??= function (cls) {
    return this.classList.contains(cls);
  };
  proto.empty ??= function () {
    while (this.firstChild) this.removeChild(this.firstChild);
  };
  proto.setAttr ??= function (name, value) {
    if (value === null) this.removeAttribute(name);
    else this.setAttribute(name, String(value));
  };
}

if (typeof HTMLElement !== "undefined") {
  /**
   * @type {HTMLElement & {
   *   onWindowMigrated?: () => () => void;
   *   show?: (this: HTMLElement) => void;
   *   hide?: (this: HTMLElement) => void;
   *   toggle?: (this: HTMLElement, visible: boolean) => void;
   *   isShown?: (this: HTMLElement) => boolean;
   *   setCssProps?: (this: HTMLElement, props: Record<string, string>) => void;
   * }}
   */
  const proto = HTMLElement.prototype;
  proto.onWindowMigrated ??= () => () => {};
  proto.show ??= function () {
    this.style.display = "";
  };
  proto.hide ??= function () {
    this.style.display = "none";
  };
  proto.toggle ??= function (visible) {
    this.style.display = visible ? "" : "none";
  };
  proto.isShown ??= function () {
    /** @type {HTMLElement | null} */
    let el = this;
    for (; el != null; el = el.parentElement)
      if (el.style.display === "none") return false;
    return true;
  };
  proto.setCssProps ??= function (props) {
    for (const [name, value] of Object.entries(props))
      this.style.setProperty(name, value);
  };
}

globalThis.requestIdleCallback ??= (callback) =>
  setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 0 }), 0);
globalThis.cancelIdleCallback ??= (handle) => clearTimeout(handle);

if (globalThis.document != null && globalThis.document.fonts == null)
  Object.defineProperty(globalThis.document, "fonts", {
    value: new EventTarget(),
    configurable: true,
  });
