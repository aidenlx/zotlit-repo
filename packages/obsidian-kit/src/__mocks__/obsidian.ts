import { EditorState } from "@codemirror/state";
import type {
  App,
  CachedMetadata,
  Command,
  Debouncer,
  GraphOptionListener,
  EditorSuggestContext,
  FrontMatterInfo,
  EventRef,
  Events as ObsidianEvents,
  HoverParent,
  HoverPopover as ObsidianHoverPopover,
  Scope as ObsidianScope,
  IconName,
  WorkspaceLeaf as ObsidianWorkspaceLeaf,
  Instruction,
  MenuPositionDef,
  Modifier,
  PaneType,
  Point,
  PluginManifest,
  SearchMatchPart,
  SearchResult,
  Setting as ObsidianSetting,
  SettingDefinitionItem,
  SettingGroup as ObsidianSettingGroup,
  UserEvent,
} from "obsidian";
import {
  parse as parseYamlSource,
  stringify as stringifyYamlSource,
} from "yaml";

import { searchFold, searchRanges } from "@zotlit/shared/search-fold";

/** Obsidian (1.15.1) ignores letter case and accents in both searches, so `muller` finds Müller. */
export function prepareSimpleSearch(
  query: string,
): (text: string) => SearchResult | null {
  const terms = searchFold(query).split(/\s+/u).filter(Boolean);
  return (text) => {
    const matches: SearchMatchPart[] = [];
    for (const term of terms) {
      const [range] = searchRanges(text, term);
      if (range === undefined) return null;
      matches.push([...range]);
    }
    return { score: -matches.length, matches };
  };
}

const GRAPHEMES = new Intl.Segmenter("und", { granularity: "grapheme" });

export function prepareFuzzySearch(
  query: string,
): (text: string) => SearchResult | null {
  const needle = searchFold(query);
  return (text) => {
    const [range] = searchRanges(text, needle);
    if (range !== undefined)
      return { score: -range[0] / 100, matches: [[...range]] };
    const letters = Array.from(needle);
    const matches: SearchMatchPart[] = [];
    let next = 0;
    for (const { segment, index } of GRAPHEMES.segment(text)) {
      const before = next;
      for (const letter of searchFold(segment))
        if (letters[next] === letter) next++;
      if (next === before) continue;
      const last = matches.at(-1);
      if (last && last[1] === index) last[1] = index + segment.length;
      else matches.push([index, index + segment.length]);
      if (next === letters.length) break;
    }
    return next === letters.length ? { score: -matches.length, matches } : null;
  };
}

export function getIcon(name: IconName): SVGSVGElement | null {
  const svg = globalThis.document?.createElementNS(
    "http://www.w3.org/2000/svg",
    "svg",
  );
  if (svg == null) return null;
  svg.setAttribute("class", `svg-icon lucide-${name}`);
  return svg;
}

export function addIcon(_iconId: string, _svgContent: string): void {}

export function setIcon(el: HTMLElement, name: IconName): void {
  const icon = getIcon(name);
  el.replaceChildren(...(icon ? [icon] : []));
  el.setAttribute("data-icon", name);
}

export function setTooltip(el: HTMLElement, tooltip: string): void {
  el.setAttribute("aria-label", tooltip);
}

function mockOf<T extends object>(members: object): T {
  return members as T;
}

function leafApp(leaf: ObsidianWorkspaceLeaf): App {
  const app: unknown = Reflect.get(leaf, "app");
  return app as App;
}

const noticeElStub = mockOf<HTMLElement>({
  addClasses: (_classes: string[]) => {},
  toggleClass: (_cls: string, _value: boolean) => {},
  createEl: (_tag: string) => ({}),
  toggle: (_show: boolean) => {},
  querySelector: (_selector: string): HTMLElement | null => null,
  get win(): Window {
    return activeWindow;
  },
});

export class Notice {
  static instances: Notice[] = [];

  noticeEl: HTMLElement = noticeElStub;
  containerEl: HTMLElement = noticeElStub;
  messageEl: HTMLElement = noticeElStub;
  buttonContainerEl: HTMLElement | null = null;
  readonly buttons: { text: string; callback: (evt: MouseEvent) => void }[] =
    [];
  hidden = false;
  message: string | DocumentFragment;
  constructor(message: string | DocumentFragment, _duration?: number) {
    this.message = message;
    Notice.instances.push(this);
  }
  setMessage(message: string | DocumentFragment): this {
    this.message = message;
    return this;
  }
  addButton(text: string, callback: (evt: MouseEvent) => void): this {
    this.buttonContainerEl ??= {
      remove: () => {
        this.buttons.length = 0;
      },
    } as HTMLElement;
    this.buttons.push({
      text,
      callback: (evt) => {
        this.hide();
        callback(evt);
      },
    });
    return this;
  }
  hide(): void {
    this.hidden = true;
  }
}

type EventCallback = (...data: unknown[]) => unknown;

interface EventEntry {
  readonly e: Events;
  readonly name: string;
  readonly fn: EventCallback;
  readonly ctx: unknown;
}

export class Events implements ObsidianEvents {
  readonly #listeners = new Map<string, EventEntry[]>();

  on(name: string, callback: EventCallback, ctx?: unknown): EventRef {
    const entry: EventEntry = { e: this, name, fn: callback, ctx };
    this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), entry]);
    return entry;
  }

  off(name: string, callback: EventCallback): void {
    this.#keep(name, (entry) => entry.fn !== callback);
  }

  offref(ref: EventRef): void {
    const entry = ref as EventEntry;
    this.#keep(entry.name, (other) => other !== entry);
  }

  trigger(name: string, ...data: unknown[]): void {
    for (const entry of this.#listeners.get(name) ?? [])
      this.tryTrigger(entry, data);
  }

  tryTrigger(evt: EventRef, args: unknown[]): void {
    const entry = evt as EventEntry;
    try {
      entry.fn.apply(entry.ctx, args);
    } catch (error) {
      setTimeout(() => {
        throw error;
      }, 0);
    }
  }

  #keep(name: string, keep: (entry: EventEntry) => boolean): void {
    const kept = (this.#listeners.get(name) ?? []).filter(keep);
    if (kept.length > 0) this.#listeners.set(name, kept);
    else this.#listeners.delete(name);
  }
}

export const editorInfoField = {};
export const editorLivePreviewField = {};
export const livePreviewState = {};

export class Component {
  #loaded = false;
  readonly #children: Component[] = [];
  #callbacks: (() => unknown)[] = [];

  load(): void {
    if (this.#loaded) return;
    this.#loaded = true;
    this.onload();
    for (const child of this.#children) child.load();
  }

  unload(): void {
    if (!this.#loaded) return;
    this.#loaded = false;
    for (const child of this.#children.splice(0)) child.unload();
    this.onunload();
    const callbacks = this.#callbacks;
    this.#callbacks = [];
    for (const callback of callbacks) callback();
  }

  register(callback: () => unknown): void {
    this.#callbacks.push(callback);
  }

  registerEvent(_ref: unknown): void {}

  registerDomEvent(
    ...[element, type, callback, options]: [
      HTMLElement,
      string,
      EventListener,
      (boolean | AddEventListenerOptions)?,
    ]
  ): void {
    element.addEventListener(type, callback, options);
    this.register(() => element.removeEventListener(type, callback, options));
  }

  addChild<T extends Component>(child: T): T {
    this.#children.push(child);
    if (this.#loaded) child.load();
    return child;
  }

  removeChild<T extends Component>(child: T): T {
    const at = this.#children.indexOf(child);
    if (at === -1) return child;
    this.#children.splice(at, 1);
    child.unload();
    return child;
  }

  onload(): void {}
  onunload(): void {}
}

export class Plugin extends Component {
  readonly app: App;
  readonly manifest: PluginManifest;

  constructor(app: App, manifest: PluginManifest) {
    super();
    this.app = app;
    this.manifest = manifest;
  }
}

export function resolveSubpath(cache: CachedMetadata, subpath: string) {
  const current = cache.headings?.find(
    ({ heading }) => subpath === `#${heading}`,
  );
  if (current) return { type: "heading", current, ...current.position };
  const footnote = cache.footnotes?.find(({ id }) => subpath === `#[^${id}]`);
  return footnote ? { type: "footnote", footnote, ...footnote.position } : null;
}

export class MarkdownRenderChild extends Component {
  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    super();
    this.containerEl = containerEl;
  }
}

export const PopoverState = {
  Showing: 0,
  Shown: 1,
  Hiding: 2,
  Hidden: 3,
} as const;
export type PopoverState = (typeof PopoverState)[keyof typeof PopoverState];

const pendingPopovers = new Set<HoverPopover>();
let clickHandlerArmed = false;

function armClickHandler(): void {
  if (clickHandlerArmed) return;
  clickHandlerArmed = true;
  window.addEventListener(
    "click",
    () => {
      for (const popover of pendingPopovers) popover.hide();
    },
    { capture: true },
  );
}

export class HoverPopover {
  readonly hoverEl: HTMLElement;
  targetEl: HTMLElement | null;
  onTarget = true;
  onHover = false;
  isFocused = false;
  staticPos: Point | null;
  state: PopoverState = PopoverState.Showing;
  readonly waitTime: number;
  hidden = false;
  readonly #parent: HoverParent;
  readonly #unload: (() => void)[] = [];
  #loaded = false;
  timer: number;

  // oxlint-disable-next-line max-params -- mirrors Obsidian's own constructor.
  constructor(
    parent: HoverParent,
    targetEl: HTMLElement | null,
    waitTime = 300,
    staticPos: Point | null = null,
  ) {
    this.hoverEl = document.createElement("div");
    this.hoverEl.className = "popover hover-popover";
    this.targetEl = targetEl;
    this.waitTime = waitTime;
    this.staticPos = staticPos;
    this.#parent = parent;
    targetEl?.addEventListener("mouseover", this.onMouseIn);
    targetEl?.addEventListener("mouseout", this.onMouseOut);
    this.hoverEl.addEventListener("mouseover", (event) => {
      if (this.hoverEl.contains(event.relatedTarget as Node | null)) return;
      this.onHover = true;
      this.transition();
    });
    this.hoverEl.addEventListener("mouseout", (event) => {
      if (this.hoverEl.contains(event.relatedTarget as Node | null)) return;
      this.onHover = false;
      this.transition();
    });
    this.timer = window.setTimeout(() => {
      this.show();
    }, waitTime);
    pendingPopovers.add(this);
    armClickHandler();
  }

  onMouseIn = (event: MouseEvent): void => {
    if (this.targetEl?.contains(event.relatedTarget as Node | null)) return;
    this.onTarget = true;
    this.transition();
  };

  onMouseOut = (event: MouseEvent): void => {
    if (this.targetEl?.contains(event.relatedTarget as Node | null)) return;
    this.onTarget = false;
    this.transition();
  };

  shouldShowSelf(): boolean {
    return (
      this.onTarget ||
      this.onHover ||
      this.isFocused ||
      this.hoverEl.contains(document.activeElement)
    );
  }

  setIsFocused(focused: boolean): void {
    this.isFocused = focused;
  }

  transition(): void {
    if (this.shouldShowSelf()) {
      if (this.state === PopoverState.Hiding) {
        this.state = PopoverState.Shown;
        clearTimeout(this.timer);
      }
    } else if (this.state === PopoverState.Showing) {
      this.hide();
    } else if (this.state === PopoverState.Shown) {
      this.state = PopoverState.Hiding;
      this.timer = window.setTimeout(() => {
        if (this.shouldShowSelf()) this.transition();
        else this.hide();
      }, this.waitTime);
    }
  }

  register(cb: () => void): void {
    this.#unload.push(cb);
  }

  load(): void {
    this.#loaded = true;
    this.onload();
  }

  onload(): void {}

  // oxlint-disable-next-line max-params -- Obsidian's own signature
  registerDomEvent(
    el: Document | HTMLElement,
    type: string,
    callback: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void {
    el.addEventListener(type, callback, options);
    this.#unload.push(() => el.removeEventListener(type, callback, options));
  }

  registerEvent(ref: EventRef): void {
    const { e } = ref as { e: Events };
    this.#unload.push(() => e.offref(ref));
  }

  show(): void {
    if (this.targetEl && !document.body.contains(this.targetEl)) {
      this.hide();
      return;
    }
    this.state = PopoverState.Shown;
    pendingPopovers.delete(this);
    this.position();
    this.onShow();
    this.load();
  }

  get #self(): ObsidianHoverPopover {
    return mockOf<ObsidianHoverPopover>(this);
  }

  onShow(): void {
    this.#parent.hoverPopover?.hide();
    this.#parent.hoverPopover = this.#self;
  }

  position(): void {
    const { body } = this.targetEl?.ownerDocument ?? activeDocument;
    if (this.hoverEl.parentElement !== body) body.appendChild(this.hoverEl);
  }

  watchResize(_el: HTMLElement): void {}

  hide(): void {
    clearTimeout(this.timer);
    pendingPopovers.delete(this);
    this.state = PopoverState.Hidden;
    this.targetEl?.removeEventListener("mouseover", this.onMouseIn);
    this.targetEl?.removeEventListener("mouseout", this.onMouseOut);
    this.onTarget = false;
    this.onHover = false;
    this.hidden = true;
    this.hoverEl.remove();
    this.onHide();
    if (this.#loaded) {
      this.#loaded = false;
      for (const cb of this.#unload.splice(0).reverse()) cb();
    }
  }

  onHide(): void {
    if (this.#parent.hoverPopover === this.#self) {
      this.#parent.hoverPopover = null;
    }
  }
}

export class TAbstractFile {
  vault!: Vault;
  path = "";
  name = "";
  parent: TFolder | null = null;
}

export class TFile extends TAbstractFile {
  stat = { type: "file", ctime: 0, mtime: 0, size: 0 } as const;
  basename = "";
  extension = "";
}

export class TExternalFile extends TFile {
  getRealPath(): string {
    return this.path.substring("file:".length);
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];

  isRoot(): boolean {
    return this.parent === null;
  }
}

export class WorkspaceLeaf {
  async setViewState(_viewState: unknown, _eState?: unknown): Promise<void> {}
  setEphemeralState(_state: unknown): void {}
}

export class View extends Component {
  readonly leaf: ObsidianWorkspaceLeaf;
  navigation = false;

  constructor(leaf: ObsidianWorkspaceLeaf) {
    super();
    this.leaf = leaf;
  }

  getEphemeralState(): Record<string, unknown> {
    return {};
  }

  setEphemeralState(_state: unknown): void {}
}

export class MarkdownView extends View {
  editor = {
    cm: { state: EditorState.create() },
    addHighlights(): void {},
  };
  previewMode = {
    rerender(_full?: boolean): void {},
  };
}

export class ItemView extends View {
  readonly containerEl: HTMLElement;
  readonly contentEl: HTMLElement;
  readonly titleEl: HTMLElement;
  app: App;

  constructor(leaf: ObsidianWorkspaceLeaf) {
    super(leaf);

    this.app = leafApp(leaf);
    if (typeof Reflect.get(leaf, "updateHeader") !== "function")
      leaf.updateHeader = () => {};
    const content = globalThis.document?.createElement("div");
    this.titleEl =
      globalThis.document?.createElement("div") ??
      ({ textContent: "" } as HTMLElement);
    if (content == null) {
      this.contentEl = {
        addClass: (..._classes: string[]) => {},
      } as HTMLElement;
      this.containerEl = this.contentEl;
      return;
    }
    (
      content as HTMLElement & { addClass: (...classes: string[]) => void }
    ).addClass = (...classes) => content.classList.add(...classes);
    this.contentEl = content;
    this.containerEl = document.createElement("div");
    this.containerEl.append(content);
  }

  readonly actions: HTMLElement[] = [];

  addAction(
    icon: string,
    title: string,
    callback: (evt: MouseEvent) => unknown,
  ): HTMLElement {
    const action = document.createElement("div");
    action.setAttribute("aria-label", title);
    action.dataset.icon = icon;
    action.addEventListener("click", callback);
    this.actions.push(action);
    return action;
  }

  async close(): Promise<void> {
    this.unload();
    await this.onClose();
  }

  protected onOpen(): Promise<void> {
    return Promise.resolve();
  }

  protected onClose(): Promise<void> {
    return Promise.resolve();
  }

  onResize(): void {}
  onPaneMenu(_menu: Menu, _source: string): void {}
  getViewType(): string {
    return "";
  }

  getDisplayText(): string {
    return "";
  }

  getIcon(): string {
    return "";
  }

  getState(): Record<string, unknown> {
    return {};
  }

  setState(_state: unknown, _result: unknown): Promise<void> {
    return Promise.resolve();
  }
}

export class FileView extends ItemView {
  file: TFile | null = null;
  allowNoFile = false;

  async loadFile(file: TFile | null): Promise<boolean> {
    const previous = this.file;
    if (previous === file) return false;
    if (previous) await this.onUnloadFile(previous);
    this.file = file;
    if (file) await this.onLoadFile(file);
    return true;
  }
  async onLoadFile(_file: TFile): Promise<void> {}
  async onUnloadFile(_file: TFile): Promise<void> {}
}

export class EditableFileView extends FileView {}

export class TextFileView extends FileView {
  readonly app: App;
  data = "";
  dirty = false;
  lastSavedData: string | null = null;
  scope: Scope | null = null;
  requestSave = (): void => {};
  constructor(leaf: ObsidianWorkspaceLeaf) {
    super(leaf);
    this.app = leafApp(leaf);
  }
  override async onLoadFile(file: TFile): Promise<void> {
    await this.loadFileInternal(file, true);
  }
  override async onUnloadFile(_file: TFile): Promise<void> {
    await this.save();
    this.lastSavedData = null;
  }
  getViewData(): string {
    return this.data;
  }
  setViewData(data: string, _clear: boolean): void {
    this.data = data;
  }
  clear(): void {
    this.data = "";
  }
  async save(): Promise<void> {
    this.data = this.getViewData();
    if (this.file === null || this.lastSavedData === null) return;
    if (this.lastSavedData === this.data) return;
    this.lastSavedData = this.data;
    await this.app.vault.modify(
      mockOf<import("obsidian").TFile>(this.file),
      this.data,
    );
  }
  async loadFileInternal(file: TFile, clear: boolean): Promise<void> {
    const source = await this.app.vault.read(
      mockOf<import("obsidian").TFile>(file),
    );
    if (this.file && this.file !== file) return;
    const previous = this.lastSavedData;
    this.lastSavedData = source;
    if (!clear && previous === source) return;
    this.data = source;
    this.setViewData(source, clear);
  }
  onPaneMenu(_menu: Menu, _source: string): void {}
  override async setState(state: unknown, result: unknown): Promise<void> {
    if (state && typeof state === "object" && "file" in state) {
      const { file } = state;
      await this.loadFile(
        typeof file === "string"
          ? (this.app.vault.getFileByPath(file) as TFile | null)
          : null,
      );
    }
    await super.setState(state, result);
  }
  override getState(): Record<string, unknown> {
    return this.file ? { file: this.file.path } : {};
  }
}

export class Vault {
  getConfig(_key: string): boolean {
    return false;
  }
  static recurseChildren(
    root: TFolder,
    cb: (file: TAbstractFile) => unknown,
  ): void {
    for (const child of root.children) {
      cb(child);
      if (child instanceof TFolder) Vault.recurseChildren(child, cb);
    }
  }
}

export class FileSystemAdapter {
  readonly basePath: string;

  constructor(basePath = "/vault") {
    this.basePath = basePath;
  }

  getBasePath(): string {
    return this.basePath;
  }

  getFullPath(normalizedPath: string): string {
    return `${this.basePath}/${normalizedPath}`;
  }
}

// oxlint-disable-next-line max-params -- mirrors Obsidian's own signature.
export function renderMatches(
  el: HTMLElement,
  text: string,
  matches: [number, number][] | null,
  offset = 0,
): void {
  let at = 0;
  for (const [start, end] of matches ?? []) {
    const from = start + offset;
    const to = end + offset;
    if (from < at || from >= text.length) continue;
    el.appendChild(document.createTextNode(text.slice(at, from)));
    const highlight = document.createElement("span");
    highlight.className = "suggestion-highlight";
    highlight.textContent = text.slice(from, to);
    el.appendChild(highlight);
    at = to;
  }
  el.appendChild(document.createTextNode(text.slice(at)));
}

export function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replaceAll(/\/+/g, "/").replace(/\/$/, "");
}

export function parseLinktext(linktext: string): {
  path: string;
  subpath: string;
} {
  const hash = linktext.indexOf("#");
  if (hash < 0) return { path: linktext, subpath: "" };
  return { path: linktext.slice(0, hash), subpath: linktext.slice(hash) };
}

export function stringifyYaml(data: unknown): string {
  return stringifyYamlSource(data);
}

export function parseYaml(source: string): unknown {
  return parseYamlSource(source);
}

export function getFrontMatterInfo(source: string): FrontMatterInfo {
  const none = {
    exists: false,
    frontmatter: "",
    from: 0,
    to: 0,
    contentStart: 0,
  };
  const from = /^---\r?\n/.exec(source)?.[0].length;
  if (from === undefined) return none;
  const close = /---(?:\r?\n|$)/g;
  close.lastIndex = from;
  let match = close.exec(source);
  while (match && source.charAt(match.index - 1) !== "\n")
    match = close.exec(source);
  if (!match) return none;
  return {
    exists: true,
    frontmatter: source.slice(from, match.index),
    from,
    to: match.index,
    contentStart: close.lastIndex,
  };
}

export abstract class EditorSuggest<T> {
  readonly scope = new Scope();
  context: EditorSuggestContext | null = null;
  limit = 0;
  readonly app: App;
  suggestEl: HTMLElement =
    typeof document === "undefined"
      ? mockOf<HTMLElement>({
          addClass: () => {},
          setAttribute: () => {},
          removeAttribute: () => {},
        })
      : document.createElement("div");

  constructor(app: App) {
    this.app = app;
  }

  setInstructions(_instructions: unknown[]): void {}

  close(): void {}

  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void;
}

const openSuggests: PopoverSuggest<never>[] = [];

/** Obsidian gives Back to what opened last. */
export function pressBack(): void {
  openSuggests.at(-1)?.onHistoryBack();
}

export abstract class PopoverSuggest<T> {
  readonly app: App;
  readonly scope = new Scope();
  readonly suggestEl = document.createElement("div");
  readonly #keyScope = mockOf<ObsidianScope>(this.scope);

  constructor(app: App) {
    this.app = app;
  }

  /** Obsidian's own takes the arrow keys, Enter and Escape while it is open. */
  open(): void {
    this.app.keymap.pushScope(this.#keyScope);
    openSuggests.push(this);
  }

  close(): void {
    this.app.keymap.popScope(this.#keyScope);
    const index = openSuggests.indexOf(this);
    if (index !== -1) openSuggests.splice(index, 1);
  }

  onHistoryBack(): void {}

  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void;
}

export abstract class AbstractInputSuggest<T> {
  static instances: AbstractInputSuggest<unknown>[] = [];

  limit = 100;
  readonly app: App;
  readonly scope = new Scope();
  readonly suggestEl: HTMLDivElement;
  readonly suggestions: {
    values: T[];
    selectedItem: number;
    forceSetSelectedItem?(at: number, event: unknown): void;
    useSelectedItem(event: KeyboardEvent | MouseEvent): boolean;
  };
  readonly #highlight: (at: number) => void;
  readonly #input: HTMLInputElement | HTMLDivElement;
  #shown = false;

  constructor(app: App, input: HTMLInputElement | HTMLDivElement) {
    this.app = app;
    this.#input = input;
    AbstractInputSuggest.instances.push(this);
    this.suggestEl = document.createElement("div");
    this.suggestEl.className = "suggestion-container";
    const items = () => [
      ...this.suggestEl.querySelectorAll<HTMLElement>(".suggestion-item"),
    ];
    const highlight = (at: number) => {
      chooser.selectedItem = at;
      items().forEach((el, i) => el.classList.toggle("is-selected", i === at));
    };
    this.#highlight = highlight;
    const chooser: AbstractInputSuggest<T>["suggestions"] = {
      values: [] as T[],
      selectedItem: 0,
      forceSetSelectedItem: (at: number, _event?: unknown) => highlight(at),
      useSelectedItem: (event: KeyboardEvent | MouseEvent) => {
        const value = chooser.values[chooser.selectedItem];
        if (value === undefined) return false;
        this.selectSuggestion(value, event);
        return true;
      },
    };
    this.suggestions = chooser;
    const move = (by: number) => () => {
      const count = chooser.values.length;
      if (count === 0) return false;
      const at = chooser.selectedItem + by;
      highlight(at < 0 ? count - 1 : at >= count ? 0 : at);
      return false;
    };
    this.scope.register([], "ArrowUp", move(-1));
    this.scope.register([], "ArrowDown", move(1));
    this.scope.register([], "Enter", (event) => {
      chooser.useSelectedItem(event);
      return false;
    });
    this.scope.register([], "Escape", () => {
      this.close();
      return false;
    });
    this.suggestEl.addEventListener("mousedown", (event) => {
      event.preventDefault();
    });
    this.suggestEl.addEventListener("click", (event) => {
      const item = (event.target as HTMLElement).closest(".suggestion-item");
      const at = items().indexOf(item as HTMLElement);
      if (at === -1) return;
      highlight(at);
      chooser.useSelectedItem(event);
    });
    input.addEventListener("input", () => this.#change());
    input.addEventListener("focus", () => this.#change());
    input.addEventListener("blur", () => this.close());
  }

  readonly #onKey = (event: KeyboardEvent) => {
    const modifiers: string[] = [];
    if (event.ctrlKey) modifiers.push("Ctrl");
    if (event.metaKey) modifiers.push("Meta");
    if (event.altKey) modifiers.push("Alt");
    if (event.shiftKey) modifiers.push("Shift");
    for (const handler of this.scope.handlers) {
      if (handler.key !== null && handler.key !== event.key) continue;
      if (
        handler.modifiers !== null &&
        (handler.modifiers.length !== modifiers.length ||
          handler.modifiers.some((modifier) => !modifiers.includes(modifier)))
      )
        continue;
      if (handler.func(event) === false) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
  };

  #change(): void {
    if (this.#input.ownerDocument.activeElement !== this.#input) return;
    const values = this.getSuggestions(this.getValue());
    if (Array.isArray(values)) this.showSuggestions(values);
    else void values.then((list) => this.showSuggestions(list));
  }

  showSuggestions(values: T[]): void {
    if (values.length === 0) {
      this.close();
      return;
    }
    const shown = this.limit > 0 ? values.slice(0, this.limit) : values;
    this.suggestions.values = shown;
    this.suggestEl.replaceChildren(
      ...shown.map((value) => {
        const el = document.createElement("div");
        el.className = "suggestion-item";
        this.renderSuggestion(value, el);
        return el;
      }),
    );
    this.#highlight(0);
    this.open();
  }

  getValue(): string {
    const input = this.#input;
    return "value" in input ? input.value : (input.textContent ?? "");
  }

  setValue(value: string): void {
    const input = this.#input;
    if ("value" in input) input.value = value;
    else input.textContent = value;
  }

  open(): void {
    if (this.#shown) return;
    this.#shown = true;
    this.#input.ownerDocument.body.appendChild(this.suggestEl);
    window.addEventListener("keydown", this.#onKey, true);
  }

  close(): void {
    if (!this.#shown) return;
    this.#shown = false;
    this.suggestEl.remove();
    window.removeEventListener("keydown", this.#onKey, true);
  }

  onSelect(
    _callback: (value: T, event: MouseEvent | KeyboardEvent) => unknown,
  ): this {
    return this;
  }

  protected abstract getSuggestions(query: string): T[] | Promise<T[]>;
  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract selectSuggestion(value: T, event: MouseEvent | KeyboardEvent): void;
}

export class Scope {
  readonly handlers: {
    modifiers: Modifier[] | null;
    key: string | null;
    func: (evt: KeyboardEvent) => boolean | void;
  }[] = [];

  readonly parent?: Scope;

  constructor(parent?: Scope) {
    this.parent = parent;
  }

  register(
    modifiers: Modifier[] | null,
    key: string | null,
    func: (evt: KeyboardEvent) => boolean | void,
  ): unknown {
    const handler = { modifiers, key, func };
    this.handlers.push(handler);
    return handler;
  }

  unregister(handler: unknown): void {
    const index = this.handlers.indexOf(
      handler as (typeof this.handlers)[number],
    );
    if (index !== -1) this.handlers.splice(index, 1);
  }
}

function openingWindow(): Window | null {
  return (globalThis as { activeWindow?: Window }).activeWindow ?? null;
}

export abstract class FuzzySuggestModal<T> {
  readonly app: App;

  constructor(app: App) {
    this.app = app;
  }
  setPlaceholder(_placeholder: string): void {}
  open(): void {}
  abstract getItems(): T[];
  abstract getItemText(item: T): string;
  abstract onChooseItem(item: T): void;
}

export abstract class SuggestModal<T> {
  readonly containerEl = {
    addClass() {},
    removeClass() {},
    get win(): Window {
      return activeWindow;
    },
  };
  readonly resultContainerEl = {
    addClass(_className: string) {},
    createDiv() {},
    setAttribute(_name: string, _value: string) {},
    removeAttribute(_name: string) {},
  };
  onOpen(): void {}
  limit = 0;
  readonly contentEl = { addClass: (_className: string) => {} };
  emptyStateText = "";
  readonly app: App;
  readonly scope = new Scope();

  constructor(app: App) {
    this.app = app;
  }

  setPlaceholder(_placeholder: string): void {}
  setTitle(_title: string): this {
    return this;
  }
  setInstructions(_instructions: Instruction[]): void {}
  win: Window | null = null;
  open(): void {
    this.win = openingWindow();
  }
  close(): void {
    this.onClose();
  }
  onClose(): void {}
  selectActiveSuggestion(_evt: MouseEvent | KeyboardEvent): void {}
  selectSuggestion(value: T, event: MouseEvent | KeyboardEvent): void {
    this.close();
    this.onChooseSuggestion(value, event);
  }

  abstract getSuggestions(query: string): T[] | Promise<T[]>;
  abstract renderSuggestion(value: T, el: HTMLElement): void;
  abstract onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void;
}

export const Keymap = {
  isModifier(_evt: MouseEvent | KeyboardEvent, _modifier: Modifier): boolean {
    return false;
  },
  isModEvent(_evt?: UserEvent | null): PaneType | boolean {
    return false;
  },
};

export function createMockPlugin(): {
  addCommand(command: Command): Command;
  commands: Map<string, Command>;
} {
  const commands = new Map<string, Command>();
  return {
    commands,
    addCommand(command: Command): Command {
      commands.set(command.id, command);
      return command;
    },
  };
}

let platformIsWin: boolean | undefined;
let platformIsMacOS: boolean | undefined;
let platformIsDesktopApp: boolean | undefined;
let platformIsMobile = false;
let platformIsPhone = false;
let platformIsIosApp = false;
let platformIsAndroidApp = false;

export const Platform = {
  get isDesktopApp(): boolean {
    if (platformIsDesktopApp === undefined)
      throw new Error(
        "Platform.isDesktopApp not configured — call setMockPlatform({ isDesktopApp }) in test setup",
      );
    return platformIsDesktopApp;
  },
  get isWin(): boolean {
    if (platformIsWin === undefined) {
      throw new Error(
        "Platform.isWin not configured — call setMockPlatform({ isWin }) in test setup",
      );
    }
    return platformIsWin;
  },
  get isMacOS(): boolean {
    if (platformIsMacOS === undefined) {
      throw new Error(
        "Platform.isMacOS not configured — call setMockPlatform({ isMacOS }) in test setup",
      );
    }
    return platformIsMacOS;
  },
  get isMobile(): boolean {
    return platformIsMobile;
  },
  get isPhone(): boolean {
    return platformIsPhone;
  },
  get isIosApp(): boolean {
    return platformIsIosApp;
  },
  get isAndroidApp(): boolean {
    return platformIsAndroidApp;
  },
};

export function setMockPlatform(overrides: {
  isWin?: boolean;
  isMacOS?: boolean;
  isDesktopApp?: boolean;
  isMobile?: boolean;
  isPhone?: boolean;
  isIosApp?: boolean;
  isAndroidApp?: boolean;
}): void {
  if (overrides.isWin !== undefined) platformIsWin = overrides.isWin;
  if (overrides.isMacOS !== undefined) platformIsMacOS = overrides.isMacOS;
  if (overrides.isDesktopApp !== undefined)
    platformIsDesktopApp = overrides.isDesktopApp;
  if (overrides.isMobile !== undefined) platformIsMobile = overrides.isMobile;
  if (overrides.isPhone !== undefined) platformIsPhone = overrides.isPhone;
  if (overrides.isIosApp !== undefined) platformIsIosApp = overrides.isIosApp;
  if (overrides.isAndroidApp !== undefined)
    platformIsAndroidApp = overrides.isAndroidApp;
}

export function resetMockPlatform(): void {
  platformIsWin = undefined;
  platformIsMacOS = undefined;
  platformIsDesktopApp = undefined;
  platformIsMobile = false;
  platformIsPhone = false;
  platformIsIosApp = false;
  platformIsAndroidApp = false;
}

export function getLanguage(): string {
  return "en";
}

export class RenderContext {}

export class DateValue {
  readonly #iso: string;

  constructor(iso: string) {
    this.#iso = iso;
  }

  static parseFromString(input: string): DateValue | null {
    return /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/.test(
      input,
    )
      ? new DateValue(input)
      : null;
  }

  renderTo(el: HTMLElement): void {
    el.textContent = `DateValue(${this.#iso})`;
  }
}

export async function requestUrl(): Promise<never> {
  throw new Error("requestUrl not configured in the Obsidian test mock");
}

export function requireApiVersion(_version: string): boolean {
  return true;
}

export const apiVersion = "1.0.0-test";

export class MenuItem {
  #title: string | DocumentFragment = "";
  #icon: string | null = null;
  #section = "";
  #checked: boolean | null = null;
  #disabled = false;
  #isLabel = false;
  #onClick: ((evt: MouseEvent | KeyboardEvent) => unknown) | null = null;

  submenu: Menu | null = null;

  get title(): string {
    return typeof this.#title === "string"
      ? this.#title
      : (this.#title.textContent ?? "");
  }

  get titleFragment(): DocumentFragment | null {
    return typeof this.#title === "string" ? null : this.#title;
  }

  get icon(): string | null {
    return this.#icon;
  }

  get checked(): boolean | null {
    return this.#checked;
  }

  get section(): string {
    return this.#section;
  }

  get disabled(): boolean {
    return this.#disabled;
  }

  get isLabel(): boolean {
    return this.#isLabel;
  }

  setTitle(title: string | DocumentFragment): this {
    this.#title = title;
    return this;
  }

  setIcon(icon: string | null): this {
    this.#icon = icon;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.#disabled = disabled;
    return this;
  }

  setWarning(_isWarning: boolean): this {
    return this;
  }

  setIsLabel(isLabel: boolean): this {
    this.#isLabel = isLabel;
    return this;
  }

  setSection(section: string): this {
    this.#section = section;
    return this;
  }

  setChecked(checked: boolean | null): this {
    this.#checked = checked;
    return this;
  }

  setSubmenu(): Menu {
    this.submenu = new Menu();
    return this.submenu;
  }

  onClick(cb: (evt: MouseEvent | KeyboardEvent) => unknown): this {
    this.#onClick = cb;
    return this;
  }

  click(evt: Partial<MouseEvent | KeyboardEvent> = {}): void {
    if (this.#disabled) return;
    this.#onClick?.(evt as MouseEvent);
  }
}

export class Menu extends Component {
  static instances: Menu[] = [];

  readonly items: MenuItem[] = [];

  position: MenuPositionDef | null = null;

  positionDoc: Document | null = null;

  parentEl: HTMLElement | null = null;

  mouseEvent: MouseEvent | null = null;

  readonly sections: string[] = [];

  readonly scope = new Scope();

  constructor() {
    super();
    Menu.instances.push(this);
    this.scope.register([], "Escape", () => {
      this.hide();
    });
  }

  addSections(sections: readonly string[]): this {
    for (const section of sections)
      if (!this.sections.includes(section)) this.sections.push(section);
    return this;
  }

  addItem(cb: (item: MenuItem) => unknown): this {
    const item = new MenuItem();
    cb(item);
    this.items.push(item);
    return this;
  }

  addSeparator(): this {
    return this;
  }

  setNoIcon(): this {
    return this;
  }

  #onHide: (() => void) | null = null;

  onHide(callback: () => void): this {
    this.#onHide = callback;
    return this;
  }

  hide(): this {
    this.unload();
    this.#onHide?.();
    return this;
  }

  #show(): void {
    setTimeout(() => this.load(), 0);
  }

  static keymap: {
    pushScope(scope: Scope): void;
    popScope(scope: Scope): void;
  } | null = null;

  override onload(): void {
    Menu.keymap?.pushScope(this.scope);
  }

  override onunload(): void {
    Menu.keymap?.popScope(this.scope);
  }

  showAtMouseEvent(evt: MouseEvent): this {
    this.mouseEvent = evt;
    this.#show();
    return this;
  }

  setParentElement(el: HTMLElement): this {
    this.parentEl = el;
    return this;
  }

  showAtPosition(position: MenuPositionDef, doc?: Document): this {
    this.position = position;
    this.positionDoc = doc ?? null;
    this.#show();
    return this;
  }
}

export function debounce<T extends unknown[], V>(
  cb: (...args: T) => V,
  _timeout?: number,
  _resetTimer?: boolean,
): Debouncer<T, V> {
  let pending: T | undefined;
  const debouncer: Debouncer<T, V> = Object.assign(
    (...args: T): Debouncer<T, V> => {
      pending = args;
      return debouncer;
    },
    {
      cancel: (): Debouncer<T, V> => {
        pending = undefined;
        return debouncer;
      },
      run: () => {
        if (pending === undefined) return;
        const args = pending;
        pending = undefined;
        return cb(...args);
      },
    },
  );
  return debouncer;
}

export class Modal {
  static instances: Modal[] = [];

  containerEl: HTMLElement = noticeElStub;
  modalEl: HTMLElement = elementOrStub();
  contentEl: HTMLElement = elementOrStub();

  title = "";
  isOpen = false;

  #closed: (() => unknown) | null = null;

  readonly app: App;

  constructor(app: App) {
    this.app = app;

    Modal.instances.push(this);
  }

  setTitle(title: string): this {
    this.title = title;
    return this;
  }

  setCloseCallback(cb: () => unknown): this {
    this.#closed = cb;
    return this;
  }

  win: Window | null = null;
  open(): void {
    this.isOpen = true;
    this.win = openingWindow();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.#closed?.();
  }

  onOpen(): void {}
  onClose(): void {}
}

function elementOrStub(): HTMLElement {
  return globalThis.document != null
    ? document.createElement("div")
    : containerElStub();
}

function containerElStub(): HTMLElement {
  return mockOf<HTMLElement>({
    addClass: (_cls: string) => {},
    addClasses: (_classes: string[]) => {},
    querySelector: (_selector: string): HTMLElement | null => null,
  });
}

const settingRows = new WeakMap<HTMLElement, Setting[]>();

export function settingsOf(containerEl: HTMLElement): Setting[] {
  return settingRows.get(containerEl) ?? [];
}

type Control =
  | ButtonComponent
  | DropdownComponent
  | TextComponent
  | ToggleComponent;
const controls = new WeakMap<HTMLElement, Control[]>();
function registerControl(containerEl: HTMLElement, control: Control): void {
  const list = controls.get(containerEl) ?? [];
  list.push(control);
  controls.set(containerEl, list);
}

export function controlsOf(containerEl: HTMLElement): Control[] {
  return controls.get(containerEl) ?? [];
}

export class Setting {
  readonly settingEl: HTMLElement = Object.assign(containerElStub(), {
    remove: () => this.#remove(),
    detach: () => this.#remove(),
  });
  readonly controlEl = containerElStub();
  readonly components: (
    | ButtonComponent
    | DropdownComponent
    | ExtraButtonComponent
    | TextComponent
    | ToggleComponent
  )[] = [];

  name = "";
  desc = "";
  tooltip = "";
  readonly classes: string[] = [];
  errorMessage: string | null = null;

  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.containerEl = containerEl;

    const rows = settingRows.get(containerEl) ?? [];
    rows.push(this);
    settingRows.set(containerEl, rows);
  }

  #remove(): void {
    const rows = settingRows.get(this.containerEl) ?? [];
    settingRows.set(
      this.containerEl,
      rows.filter((row) => row !== this),
    );
  }

  setName(name: string): this {
    this.name = name;
    return this;
  }

  setTooltip(tooltip: string): this {
    this.tooltip = tooltip;
    return this;
  }

  setClass(cls: string): this {
    this.classes.push(cls);
    return this;
  }

  setDesc(desc: string): this {
    this.desc = desc;
    return this;
  }

  setErrorMessage(message: string | null): this {
    this.errorMessage = message;
    return this;
  }

  setHeading(): this {
    return this;
  }

  addDropdown(cb: (dropdown: DropdownComponent) => unknown): this {
    return this.#add(new DropdownComponent(this.containerEl), cb);
  }

  addText(cb: (text: TextComponent) => unknown): this {
    return this.#add(new TextComponent(this.containerEl), cb);
  }

  addTextArea(cb: (text: TextAreaComponent) => unknown): this {
    return this.#add(new TextAreaComponent(this.containerEl), cb);
  }

  addToggle(cb: (toggle: ToggleComponent) => unknown): this {
    return this.#add(new ToggleComponent(this.containerEl), cb);
  }

  addButton(cb: (button: ButtonComponent) => unknown): this {
    return this.#add(new ButtonComponent(this.containerEl), cb);
  }

  addExtraButton(cb: (button: ExtraButtonComponent) => unknown): this {
    return this.#add(new ExtraButtonComponent(this.containerEl), cb);
  }

  #add<
    T extends
      | ButtonComponent
      | DropdownComponent
      | ExtraButtonComponent
      | TextComponent
      | ToggleComponent,
  >(component: T, cb: (component: T) => unknown): this {
    this.components.push(component);
    cb(component);
    return this;
  }
}

export function obsidianSetting(setting: Setting): ObsidianSetting {
  return mockOf<ObsidianSetting>(setting);
}

export function renderRow<K extends string>(
  row: SettingDefinitionItem<K>,
): Setting & { readonly cleanup: (() => void) | undefined } {
  if (!("render" in row) || !row.render)
    throw new Error("Expected a render row");
  const setting = new Setting(document.createElement("div"));
  const cleanup = row.render(
    obsidianSetting(setting),
    {} as ObsidianSettingGroup,
  );
  return Object.assign(setting, {
    cleanup: typeof cleanup === "function" ? cleanup : undefined,
  });
}

export class DropdownComponent {
  options: { value: string; label: string; disabled?: boolean }[] = [];

  selectEl = mockOf<HTMLSelectElement>({
    replaceChildren: () => {
      this.options.length = 0;
    },
    options: this.options,
  });

  #value = "";
  #changed: ((value: string) => unknown) | null = null;

  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.containerEl = containerEl;

    registerControl(containerEl, this);
  }

  addOption(value: string, label: string): this {
    this.options.push({ value, label });
    return this;
  }

  addOptions(options: Record<string, string>): this {
    for (const [value, label] of Object.entries(options))
      this.addOption(value, label);
    return this;
  }

  getValue(): string {
    return this.#value;
  }

  setValue(value: string): this {
    this.#value = value;
    return this;
  }

  onChange(cb: (value: string) => unknown): this {
    this.#changed = cb;
    return this;
  }

  choose(value: string): void {
    if (this.options.find((option) => option.value === value)?.disabled) return;
    this.#value = value;
    this.#changed?.(value);
  }
}

function inputElStub(): HTMLInputElement {
  const input = {
    value: "",
    addClass: (..._classNames: string[]) => {},
    placeholder: "",
    validationMessage: "",
    setCustomValidity: (message: string) => {
      input.validationMessage = message;
    },
    reportValidity: () => !input.validationMessage,
    addEventListener: () => {},
    removeEventListener: () => {},
    focus: () => {},
    select: () => {},
    attributes: {} as Record<string, string>,
    setAttr: (name: string, value: string) => {
      input.attributes[name] = value;
    },
  };
  return mockOf<HTMLInputElement>(input);
}

export class TextComponent {
  inputEl: HTMLInputElement = inputElStub();

  #changed: ((value: string) => unknown) | null = null;

  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.containerEl = containerEl;

    registerControl(containerEl, this);
  }

  getValue(): string {
    return this.inputEl.value;
  }

  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }

  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.inputEl.disabled = disabled;
    return this;
  }

  onChange(cb: (value: string) => unknown): this {
    this.#changed = cb;
    return this;
  }

  type(value: string): void {
    this.setValue(value);
    this.#changed?.(value);
  }
}

export class TextAreaComponent extends TextComponent {}

export class ToggleComponent {
  #value = false;
  #changed: ((value: boolean) => unknown) | undefined;
  readonly toggleEl: HTMLElement;
  disabled = false;
  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.containerEl = containerEl;

    registerControl(containerEl, this);
    this.toggleEl = containerEl.createEl("label");
  }
  getValue(): boolean {
    return this.#value;
  }
  setValue(value: boolean): this {
    if (this.#value !== value) {
      this.#value = value;
      this.#changed?.(value);
    }
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }
  registerOptionListener(
    listeners: Record<string, GraphOptionListener>,
    key: string,
  ): this {
    listeners[key] = (value?: unknown) => {
      if (typeof value === "boolean") this.setValue(value);
      return this.getValue();
    };
    return this;
  }
  onChange(callback: (value: boolean) => unknown): this {
    this.#changed = callback;
    return this;
  }
  toggle(value: boolean): void {
    if (!this.disabled) this.setValue(value);
  }
}

export class ExtraButtonComponent {
  icon = "";
  tooltip = "";
  disabled = false;

  #clicked: ((evt: MouseEvent) => unknown) | null = null;

  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.containerEl = containerEl;
  }

  setIcon(icon: string): this {
    this.icon = icon;
    return this;
  }

  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }

  setTooltip(tooltip: string): this {
    this.tooltip = tooltip;
    return this;
  }

  onClick(cb: (evt: MouseEvent) => unknown): this {
    this.#clicked = cb;
    return this;
  }

  click(): void {
    this.#clicked?.({} as MouseEvent);
  }
}

export class ButtonComponent {
  setDestructive(): this {
    return this;
  }
  buttonEl: HTMLElement = noticeElStub;

  text = "";
  icon = "";
  tooltip = "";

  setIcon(icon: string): this {
    this.icon = icon;
    return this;
  }

  setTooltip(tooltip: string): this {
    this.tooltip = tooltip;
    return this;
  }

  // oxlint-disable-next-line no-thenable -- mirrors Obsidian's own component signature.
  then(cb: (button: this) => unknown): this {
    cb(this);
    return this;
  }

  #clicked: ((evt: MouseEvent) => unknown) | null = null;

  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.containerEl = containerEl;

    registerControl(containerEl, this);
  }

  onClick(cb: (evt: MouseEvent) => unknown): this {
    this.#clicked = cb;
    return this;
  }

  setButtonText(text: string): this {
    this.text = text;
    return this;
  }

  setDisabled(_disabled: boolean): this {
    return this;
  }

  setCta(): this {
    return this;
  }

  setWarning(): this {
    return this;
  }

  click(): void {
    this.#clicked?.({} as MouseEvent);
  }
}

export class ConfirmationButton extends ButtonComponent {
  setDisabled(_disabled: boolean): this {
    return this;
  }
  setDestructive(): this {
    return this;
  }
}

export class ConfirmationModal {
  readonly contentEl =
    globalThis.document != null
      ? document.createElement("div")
      : containerElStub();
  #closed: (() => void) | undefined;
  constructor(_app: App) {}
  setTitle(_title: string): this {
    return this;
  }
  setContent(content: string | DocumentFragment): this {
    if (typeof content === "string") this.contentEl.textContent = content;
    else this.contentEl.replaceChildren(content);
    return this;
  }
  addCheckbox(_label: string, _changed: (value: boolean) => void): this {
    return this;
  }
  addButton(cb: (button: ConfirmationButton) => unknown): this {
    cb(new ConfirmationButton(noticeElStub));
    return this;
  }
  addCancelButton(_label: string): this {
    return this;
  }
  setCloseCallback(callback: () => void): this {
    this.#closed = callback;
    return this;
  }
  win: Window | null = null;
  open(): void {
    this.win = openingWindow();
  }
  close(): void {
    this.#closed?.();
  }
}

export class PluginSettingTab {
  constructor(_app: App, _plugin: unknown) {}
  update(): void {}
  hide(): void {}
}
