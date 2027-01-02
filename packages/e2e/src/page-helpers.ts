import type { WorkspaceContainer, WorkspaceLeaf } from "obsidian";
import type { MouseEvent as ReactMouseEvent } from "react";

import type { E2eServices } from "@zotlit/obsidian/e2e";
import type { Effect as PluginEffect } from "@zotlit/plugin-kernel/effect.ts";
import type { QueryView } from "@zotlit/query-views/obsidian/query-view/view.tsx";
import type { TemplateWorkbenchView } from "@zotlit/template-workbench/desktop/view/view.tsx";

import type { PageApp, TabGroup } from "./page-host.ts";
import type { createPageInput } from "./page-input.ts";
import type {
  LinkMarkdownView,
  LinkSettings,
  LinkGesture,
} from "./page-links-types.ts";
import type {
  PreparationTrial,
  PreparationService,
  PagePdfReaderView,
  BackgroundWindow,
} from "./page-notes-types.ts";
import type {
  WalkthroughLeaf,
  WalkthroughViews,
} from "./page-walkthrough-types.ts";
import type { createReaderHandle } from "./reader-handle.ts";

export interface NoteQueryView {
  path: string;
  kind: {
    name: string;
    opens: string;
    closes: string | null;
    index: number;
    selector: string;
    src: string | null;
  };
}

export type QueryViewElement = HTMLElement & {
  zotlitQueryView?: QueryView;
};
export interface MenuRow {
  label: string;
  el: HTMLElement;
  checked: boolean;
  disabled: boolean;
}

export interface OpenMenu {
  el: HTMLElement;
  rows: MenuRow[];
  press(label: string): void;
  submenu(label: string): Promise<OpenMenu>;
  close(): Promise<void>;
}

export interface PageScratch {
  windowBeforeReload?: boolean;
}

export function createPageHelpers(
  app: PageApp,
  createReader: typeof createReaderHandle,
  createInput: typeof createPageInput,
) {
  const scratch: PageScratch = {};
  const input = createInput();
  function press<T extends HTMLElement>(
    el: T | null | undefined,
    what: string,
  ): T {
    if (!el) throw new Error(`Missing: ${what}`);
    el.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: "instant",
    });
    const r = el.getBoundingClientRect();
    if (!el.checkVisibility() || r.width === 0 || r.height === 0)
      throw new Error(
        `Not visible: ${what} (${r.width}x${r.height}${el.checkVisibility() ? "" : ", hidden"})`,
      );
    const hit = el.ownerDocument.elementFromPoint(
      r.left + r.width / 2,
      r.top + r.height / 2,
    );
    if (!hit || !(hit === el || el.contains(hit)))
      throw new Error(
        `Covered: ${what} (by ${hit ? hit.outerHTML.slice(0, 80) : "nothing"})`,
      );
    el.click();
    return el;
  }
  function settingRow(name: string): HTMLElement | undefined {
    return Array.from(
      (
        app.setting.getPopoutWindow()?.document ?? app.setting.containerEl
      ).querySelectorAll<HTMLElement>(".setting-item"),
    ).find(
      (row) => row.querySelector(".setting-item-name")?.textContent === name,
    );
  }
  function truthy<T>(
    value: T,
  ): value is NonNullable<Exclude<T, false | 0 | "">> {
    return Boolean(value);
  }
  async function until<T>(
    what: string,
    ok: () => T | Promise<T>,
    timeout = 2000,
  ): Promise<NonNullable<Exclude<T, false | 0 | "">>> {
    const end = performance.now() + timeout;
    for (;;) {
      const value = await ok();
      if (truthy(value)) return value;
      if (performance.now() > end) throw new Error(`Timed out: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  /** Waits a fixed time where the time is the subject of the check: a delay of the product, or a window in which a change must not happen. Every other wait waits on a signal (policies/test-timing.md). A performance trace shows the window under its reason. */
  async function observeFor(ms: number, reason: string): Promise<void> {
    const start = performance.now();
    await new Promise((resolve) => setTimeout(resolve, ms));
    performance.measure(reason, { start, duration: ms });
  }
  const readerHandle = createReader(app, until);
  function stands<T extends HTMLElement>(
    target: T | null | undefined | (() => T | null | undefined),
    what: string,
    timeout = 5000,
  ) {
    return until(
      `${what} stands`,
      () => {
        const el = typeof target === "function" ? target() : target;
        if (!el?.isConnected || !el.checkVisibility()) return false;
        const split = el.closest(".workspace-split") ?? el;
        const r = el.getBoundingClientRect();
        const hit = el.ownerDocument.elementFromPoint(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
        return split.getAnimations({ subtree: true }).length === 0 &&
          hit &&
          (hit === el || el.contains(hit))
          ? el
          : false;
      },
      timeout,
    );
  }
  function valueOf(
    el:
      | HTMLButtonElement
      | HTMLSelectElement
      | HTMLInputElement
      | null
      | undefined,
  ) {
    return el
      ? el.tagName === "BUTTON"
        ? el.dataset.value
        : el.value
      : undefined;
  }
  function labelledInput(root: ParentNode | null | undefined, name: string) {
    return (
      [...(root?.querySelectorAll<HTMLInputElement>("input") ?? [])].find(
        (input) => {
          const nameId = input.getAttribute("aria-labelledby");
          return (
            nameId !== null &&
            input.ownerDocument.getElementById(nameId)?.textContent === name
          );
        },
      ) ?? null
    );
  }
  async function pick<T extends HTMLButtonElement | HTMLSelectElement>(
    el: T | null | undefined,
    value: string,
    what: string,
  ): Promise<T> {
    if (!el) throw new Error(`Missing: ${what}`);
    if (el.tagName === "SELECT") {
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return el;
    }
    press(el, what);
    const button = el as HTMLButtonElement;
    const popup = await until(`${what} opens`, () =>
      button.ownerDocument.querySelector<HTMLElement>("[data-select-popup]"),
    );
    const row = await until(`${what} offers ${value}`, () =>
      popup.querySelector<HTMLElement>(
        `[role=option][data-value="${CSS.escape(value)}"]`,
      ),
    );
    press(row, `${what} row ${value}`);
    await until(`${what} shuts`, () => !popup.isConnected);
    return el;
  }
  // oxlint-disable-next-line max-params -- Preserve the page gesture API during the migration.
  function fire(
    type: string,
    x: number,
    y: number,
    target?: Element | null,
    extra?: PointerEventInit,
  ): Element {
    const node = target ?? document.elementFromPoint(x, y);
    if (!node) throw new Error(`No element at ${x},${y}`);
    const init = {
      clientX: x,
      clientY: y,
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      buttons: type === "pointerup" || type === "click" ? 0 : 1,
      view: window,
      ...extra,
    };
    node.dispatchEvent(
      type === "click"
        ? new MouseEvent(type, init)
        : new PointerEvent(type, init),
    );
    return node;
  }
  function tap(x: number, y: number) {
    const node = fire("pointerdown", x, y);
    fire("pointerup", x, y, node);
    fire("click", x, y, node);
    return node;
  }
  async function hideSidebars(cleanup: AsyncDisposableStack) {
    const sides = [app.workspace.leftSplit, app.workspace.rightSplit].filter(
      (side) => !side.collapsed,
    ) as (import("obsidian").WorkspaceSidedock & {
      containerEl: HTMLElement;
    })[];
    const panes = document.querySelector<HTMLElement>(
      ".workspace-split.mod-root",
    )!;
    const width = panes.offsetWidth;
    cleanup.defer(async () => {
      await until(
        "the panes at their width again",
        () => panes.offsetWidth === width,
      );
    });
    for (const side of sides) {
      side.collapse();
      cleanup.defer(() => side.expand());
    }
    await until("the sidebars to give their room to the panes", () =>
      sides.every(({ containerEl }) => containerEl.offsetWidth === 0),
    );
  }
  function trusted(win: Window) {
    const contents = (
      win as Window & {
        electronWindow: {
          webContents: { sendInputEvent(event: object): void };
        };
      }
    ).electronWindow.webContents;
    const zoom = (
      require("electron") as { webFrame: { getZoomFactor(): number } }
    ).webFrame.getZoomFactor();
    const delivered = (type: string) =>
      new Promise<Event>((resolve) =>
        win.addEventListener(type, resolve, { once: true, capture: true }),
      );
    const pointIn = (el: Element, offset?: { x: number; y: number }) => {
      const b = el.getBoundingClientRect();
      return {
        x: Math.round((b.left + (offset?.x ?? b.width / 2)) * zoom),
        y: Math.round((b.top + (offset?.y ?? b.height / 2)) * zoom),
      };
    };
    return {
      key: async (keyCode: string, modifiers: string[] = []) => {
        const up = delivered("keyup");
        input.sendKey(keyCode, { modifiers, win });
        await up;
      },
      click: async (
        el: Element,
        offset?: { x: number; y: number },
        button: "left" | "right" = "left",
      ) => {
        const at = { ...pointIn(el, offset), button, clickCount: 1 };
        const up = delivered("mouseup");
        contents.sendInputEvent({ type: "mouseDown", ...at });
        contents.sendInputEvent({ type: "mouseUp", ...at });
        await up;
      },
      hold: async (el: Element, during: () => Promise<unknown>) => {
        const at = { ...pointIn(el), button: "left", clickCount: 1 };
        const up = delivered("mouseup");
        contents.sendInputEvent({ type: "mouseDown", ...at });
        try {
          await during();
        } finally {
          contents.sendInputEvent({ type: "mouseUp", ...at });
          await up;
        }
      },
      clicks: async (
        el: Element,
        count: number,
        offset?: { x: number; y: number },
      ) => {
        const at = { ...pointIn(el, offset), button: "left" };
        for (let clickCount = 1; clickCount <= count; clickCount++) {
          const up = delivered("mouseup");
          contents.sendInputEvent({ type: "mouseDown", ...at, clickCount });
          contents.sendInputEvent({ type: "mouseUp", ...at, clickCount });
          await up;
        }
      },
      drag: async (
        from: { x: number; y: number },
        to: { x: number; y: number },
      ) => {
        const point = ({ x, y }: { x: number; y: number }) => ({
          x: Math.round(x * zoom),
          y: Math.round(y * zoom),
        });
        const button = { button: "left", clickCount: 1 };
        // A page that prevents the default of a pointerdown gets no mouseup.
        const up = delivered("pointerup");
        contents.sendInputEvent({
          type: "mouseDown",
          ...point(from),
          ...button,
        });
        contents.sendInputEvent({
          type: "mouseMove",
          ...point(to),
          modifiers: ["leftbuttondown"],
        });
        contents.sendInputEvent({ type: "mouseUp", ...point(to), ...button });
        await up;
      },
      dragText: async (
        from: { x: number; y: number },
        scrollToEnd: () => Promise<{ x: number; y: number }>,
      ) => {
        const send = (type: string, { x, y }: { x: number; y: number }) =>
          contents.sendInputEvent({
            type,
            x: Math.round(x * zoom),
            y: Math.round(y * zoom),
            button: "left",
            clickCount: 1,
            modifiers: ["leftbuttondown"],
          });
        const selected = () => win.getSelection()!.toString();
        const up = delivered("mouseup");
        win.getSelection()!.removeAllRanges();
        send("mouseDown", from);
        // Chromium finds the start of the selection on the first move, so that move comes before the scroll.
        const isVertical =
          win.document.elementFromPoint(from.x, from.y)?.getAttribute("dir") ===
          "ttb";
        send("mouseMove", {
          x: from.x + (isVertical ? 0 : 24),
          y: from.y + (isVertical ? 24 : 0),
        });
        const started = await until("the selection to start", selected);
        const end = await scrollToEnd();
        send("mouseMove", end);
        await until(
          "the selection to reach the end of the passage",
          () => selected() !== started,
        );
        send("mouseUp", end);
        await up;
      },
    };
  }
  async function openToolbarPopover(contentEl: HTMLElement, hook: string) {
    const selector = `[data-query-popover="${hook}"]`;
    if (!contentEl.doc.querySelector(selector))
      press(
        await until(`${hook} toolbar button`, () =>
          contentEl.querySelector<HTMLElement>(
            `[data-query-toolbar="${hook}"]`,
          ),
        ),
        `${hook} toolbar button`,
      );
    return until(`${hook} popover opens`, () =>
      contentEl.doc.querySelector<HTMLElement>(selector),
    );
  }
  async function closeToolbarPopover(contentEl: HTMLElement, hook: string) {
    const selector = `[data-query-popover="${hook}"]`;
    if (!contentEl.doc.querySelector(selector)) return;
    press(
      contentEl.querySelector<HTMLElement>(`[data-query-toolbar="${hook}"]`),
      `${hook} toolbar button`,
    );
    await until(
      `${hook} popover closes`,
      () => !contentEl.doc.querySelector(selector),
    );
  }
  function closePopovers(doc: Document) {
    doc.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }
  function openMenus(): HTMLElement[] {
    return [
      ...new Set([...windowDocuments(), app.setting.containerEl.doc]),
    ].flatMap((doc) => [...doc.querySelectorAll<HTMLElement>(".menu")]);
  }
  async function menu(
    what: string,
    open?: () => unknown,
    timeout = 10_000,
  ): Promise<OpenMenu> {
    const before = new Set(open ? openMenus() : []);
    await open?.();
    const el = await until(
      `${what} opens`,
      () => openMenus().findLast((shown) => !before.has(shown)),
      timeout,
    );
    // Obsidian shows a Menu and binds its keys in a timer of the main window, also for a menu in a pop-out. A press before that timer leaves the keys bound with no menu.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    const rows = Array.from(
      el.querySelectorAll<HTMLElement>(".menu-item"),
      (row) => ({
        label: row.querySelector(".menu-item-title")?.textContent.trim() ?? "",
        el: row,
        checked: row.classList.contains("mod-checked"),
        disabled: row.classList.contains("is-disabled"),
      }),
    );
    const pressRow = (label: string) => {
      const row = rows.find((each) => each.label === label);
      if (!row)
        throw new Error(
          `Missing: ${label} in ${what} (${rows.map((each) => each.label).join(", ")})`,
        );
      press(row.el, label);
    };
    return {
      el,
      rows,
      press: pressRow,
      submenu: (label) =>
        menu(`${what}: ${label}`, () => pressRow(label), timeout),
      close: async () => {
        while (el.isConnected) {
          const open = openMenus().length;
          activeDocument.body.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
          );
          await until(`${what} closes`, () => openMenus().length < open);
        }
      },
    };
  }
  function windowDocuments(): Document[] {
    const docs = new Set([document]);
    app.workspace.iterateAllLeaves((leaf) => {
      docs.add(leaf.view.containerEl.doc);
    });
    return [...docs];
  }
  function openTabs(): { leaf: WorkspaceLeaf; name: string }[] {
    const { leftSplit, rightSplit } = app.workspace;
    const tabs: { leaf: WorkspaceLeaf; name: string }[] = [];
    app.workspace.iterateAllLeaves((leaf) => {
      const { type, state } = leaf.getViewState();
      if (type === "empty") return;
      const root = leaf.getRoot();
      const file =
        root === leftSplit || root === rightSplit ? undefined : state?.file;
      tabs.push({
        leaf,
        name: typeof file === "string" ? `${type} ${file}` : type,
      });
    });
    return tabs;
  }
  function workbenchSurfaces() {
    const surfaces = (type: keyof WalkthroughViews) =>
      leavesOfType(type).map((leaf) => {
        const win = leaf.getContainer().win;
        return {
          window: win === window ? "main" : "popout",
          closed: win.closed,
          state: JSON.stringify(leaf.view.getState()),
          tabs: Array.from(
            leaf.view.containerEl.querySelectorAll("[role=tab]"),
            (tab) => tab.textContent.trim(),
          ),
          content:
            leaf.view.containerEl.querySelector(".view-content")
              ?.childElementCount ?? null,
          panels: Array.from(
            leaf.view.containerEl.querySelectorAll("[data-panel]"),
            (panel) => panel.getAttribute("data-panel"),
          ),
        };
      });
    return {
      workbench: surfaces("zotlit-template-workbench"),
      explorer: surfaces("zotlit-template-data-explorer"),
      activeLeaf: app.workspace.activeLeaf?.view.getViewType() ?? null,
      activeWindow: activeWindow === window ? "main" : "popout",
      focused: activeDocument.hasFocus(),
      modals: windowDocuments().flatMap((doc) =>
        Array.from(
          doc.querySelectorAll(".modal-container .modal"),
          (modal) => ({
            className: modal.className,
            title: modal.querySelector(".modal-title")?.textContent ?? null,
            text: modal.textContent.slice(0, 400),
          }),
        ),
      ),
    };
  }
  function popupEditor() {
    return document.querySelector<HTMLElement>(
      ".zt-pdf-mark-popup .cm-content",
    );
  }
  async function pickQueryView(view: { contentEl: HTMLElement }, name: string) {
    press(
      view.contentEl.querySelector<HTMLElement>("[data-query-view-menu]"),
      "View menu",
    );
    const row = await until(`view menu row ${name}`, () =>
      view.contentEl.doc.querySelector<HTMLElement>(
        `[data-query-view-list] [data-query-view-row="${CSS.escape(name)}"]`,
      ),
    );
    press(row, name);
  }
  function listAnnotations(source: string): string {
    const start = source.indexOf("## Annotations\n\n```zotquery\n");
    const end =
      start < 0
        ? -1
        : source.indexOf(
            "```\n",
            start + "## Annotations\n\n```zotquery\n".length,
          );
    if (end < 0) throw new Error("Default Profile has no Query Block");
    return `${source.slice(0, start)}{% managed %}\n{% for annotation in zt.annotations %}\n{% render_annotation annotation %}\n{% endfor %}\n{% endmanaged %}\n${source.slice(end + 4)}`;
  }
  function menuEvent(currentTarget: HTMLElement): ReactMouseEvent<HTMLElement> {
    const nativeEvent = new MouseEvent("click");
    let stopped = false;
    return {
      currentTarget,
      target: currentTarget,
      nativeEvent,
      altKey: false,
      button: 0,
      buttons: 0,
      clientX: 0,
      clientY: 0,
      ctrlKey: false,
      metaKey: false,
      movementX: 0,
      movementY: 0,
      pageX: 0,
      pageY: 0,
      relatedTarget: null,
      screenX: 0,
      screenY: 0,
      shiftKey: false,
      getModifierState: (key) => nativeEvent.getModifierState(key),
      bubbles: false,
      cancelable: false,
      defaultPrevented: false,
      eventPhase: 0,
      isTrusted: false,
      preventDefault: () => nativeEvent.preventDefault(),
      isDefaultPrevented: () => nativeEvent.defaultPrevented,
      stopPropagation: () => {
        stopped = true;
        nativeEvent.stopPropagation();
      },
      isPropagationStopped: () => stopped,
      persist: () => {},
      timeStamp: nativeEvent.timeStamp,
      type: "click",
      detail: 0,
      view: {
        document,
        styleMedia: {
          type: "screen",
          matchMedium: (query: string) => matchMedia(query).matches,
        },
      },
    };
  }
  async function installAnnotationPreparation(
    services: E2eServices,
    trial: PreparationTrial,
    effectPath: string,
  ) {
    const Effect = require(effectPath) as typeof PluginEffect;
    const context = await services.runtime.context();
    trial.preparation = context.mapUnsafe.get(
      "zotlit/excerpt-image/ExcerptPreparation",
    ) as PreparationService;
    if (trial.preparation == null)
      throw new Error("ExcerptPreparation service missing");
    // oxlint-disable-next-line typescript/unbound-method -- the original method is replaced for the test and restored by identity
    trial.originalPreparation = trial.preparation.forCard;
    trial.preparation.forCard = (options) =>
      Effect.gen(function* () {
        trial.started = true;
        trial.prepareCalls++;
        trial.options = options;
        yield* Effect.promise(() => trial.gate);
        return yield* trial.originalPreparation.call(
          trial.preparation,
          options,
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            trial.finished++;
          }),
        ),
      );
  }
  function resetAnnotationPreparation(trial: PreparationTrial) {
    trial.started = false;
    trial.prepareCalls = 0;
    trial.finished = 0;
    trial.options = null;
    trial.gate = new Promise<void>((resolve) => {
      trial.release = resolve;
    });
  }
  function restoreAnnotationPreparation(trial: PreparationTrial) {
    trial.release?.();
    if (trial.originalPreparation != null)
      trial.preparation.forCard = trial.originalPreparation;
  }
  function leavesOfType<K extends keyof WalkthroughViews>(
    type: K,
  ): WalkthroughLeaf<K>[] {
    return app.workspace.getLeavesOfType(type) as WalkthroughLeaf<K>[];
  }
  function measure(
    cm: import("obsidian").MarkdownView["editor"]["cm"],
  ): Promise<void> {
    return new Promise((resolve) =>
      cm.requestMeasure({ read: () => null, write: () => resolve() }),
    );
  }
  let pending: { wait: string; checks: number; since: number } | null = null;
  function pendingWait() {
    return (
      pending && {
        wait: pending.wait,
        checks: pending.checks,
        ms: Math.round(performance.now() - pending.since),
      }
    );
  }
  async function waitFor<T>(
    read: () => T,
    expected: T,
    label: string,
  ): Promise<T> {
    using timers = new DisposableStack();
    const state = { wait: label, checks: 0, since: performance.now() };
    pending = state;
    timers.defer(() => {
      if (pending === state) pending = null;
    });
    let lastError: Error | undefined;
    for (let attempt = 0; attempt < 200; attempt++) {
      const actual = read();
      if (JSON.stringify(actual) === JSON.stringify(expected)) return actual;
      lastError = new Error(
        `${label}: expected ${JSON.stringify(
          expected,
        )}, received ${JSON.stringify(actual)}`,
      );
      state.wait = lastError.message;
      state.checks = attempt + 1;
      await new Promise<void>((resolve) =>
        timers.adopt(setTimeout(resolve, 25), clearTimeout),
      );
    }
    throw lastError!;
  }
  async function annotationOpenSubpath(
    gesture: () => void | Promise<void>,
  ): Promise<Record<string, string>> {
    const proto = Object.getPrototypeOf(
      app.workspace.getMostRecentLeaf(),
    ) as Pick<WorkspaceLeaf, "setEphemeralState">;
    const native = proto.setEphemeralState;
    let subpath: string | null = null;
    proto.setEphemeralState = new Proxy(native, {
      apply: (
        target,
        receiver: WorkspaceLeaf,
        args: [state: { subpath?: string } | null | undefined],
      ) => {
        const [state] = args;
        if (
          subpath === null &&
          typeof state?.subpath === "string" &&
          state.subpath.includes("zt-annotation=")
        )
          subpath = state.subpath;
        return Reflect.apply(target, receiver, args);
      },
    });
    try {
      await gesture();
      const found = await until(
        "the PDF opens at the Annotation",
        () => subpath,
        10000,
      );
      return Object.fromEntries(
        new URLSearchParams(found.startsWith("#") ? found.slice(1) : found),
      );
    } finally {
      proto.setEphemeralState = native;
    }
  }
  function workbench(
    selector: { path?: string; originatingNote?: string } = {},
  ) {
    const views = app.workspace
      .getLeavesOfType("zotlit-template-workbench")
      .map((leaf) => leaf.view as TemplateWorkbenchView);
    if (selector.path)
      return views.find((view) => view.file?.path === selector.path);
    if (selector.originatingNote)
      return (
        views.find(
          (view) => view.originatingNote?.path === selector.originatingNote,
        ) ?? views[0]
      );
    return app.workspace.activeLeaf?.view.getViewType() ===
      "zotlit-template-workbench"
      ? (app.workspace.activeLeaf.view as TemplateWorkbenchView)
      : undefined;
  }
  function fieldsPopover(view: TemplateWorkbenchView | undefined) {
    const id = view?.containerEl
      .querySelector(
        '.view-action[aria-haspopup="dialog"][aria-controls^="zt-fields-popover-"]',
      )
      ?.getAttribute("aria-controls");
    return (id && view?.contentEl.doc.getElementById(id)) || null;
  }
  function fieldsDock(view: TemplateWorkbenchView | undefined) {
    return (
      view?.contentEl.querySelector<HTMLElement>('[data-panel="fields"]') ??
      null
    );
  }
  function previewPanel(view: TemplateWorkbenchView | undefined) {
    return (
      view?.contentEl.querySelector<HTMLElement>('[data-panel="preview"]') ??
      null
    );
  }
  function itemRow(view: TemplateWorkbenchView | undefined) {
    return (
      view?.contentEl.querySelector<HTMLElement>("[data-workbench-item-row]") ??
      null
    );
  }
  function tabStripInsets(view: TemplateWorkbenchView | undefined) {
    const row = itemRow(view);
    const strip = view?.contentEl.querySelector<HTMLElement>("[role=tablist]");
    const tab = strip?.querySelector<HTMLElement>("[role=tab]");
    if (!row || !strip || !tab) return null;
    const rule = Number.parseFloat(getComputedStyle(strip).borderBottomWidth);
    return {
      above: Math.round(
        tab.getBoundingClientRect().top - row.getBoundingClientRect().bottom,
      ),
      below: Math.round(
        strip.getBoundingClientRect().bottom -
          rule -
          tab.getBoundingClientRect().bottom,
      ),
    };
  }
  function pdfView(path: string): PagePdfReaderView | undefined {
    return app.workspace
      .getLeavesOfType(readerHandle.viewType)
      .map(({ view }) => view as PagePdfReaderView)
      .find(
        (view) =>
          view.file?.path === path &&
          view.containerEl.getBoundingClientRect().width > 0,
      );
  }
  function pdfReader(path: string) {
    const view = pdfView(path);
    return view?.reader ? { view, reader: view.reader } : undefined;
  }
  function clientOfFirstPage(view: PagePdfReaderView, x: number, y: number) {
    const overlay = view
      .reader!.pageAt(0)!
      .div.querySelector<SVGSVGElement>(".zt-pdf-annotation-overlay")!;
    const box = overlay.getBoundingClientRect();
    const frame = overlay.viewBox.baseVal;
    return {
      x: box.left + ((x - frame.x) * box.width) / frame.width,
      y: box.top + ((frame.y + frame.height - y) * box.height) / frame.height,
    };
  }
  const readerPart = (view: PagePdfReaderView, part: string) =>
    view.containerEl.querySelector<HTMLElement>(`[data-zpr-part="${part}"]`);
  function toolButton(view: PagePdfReaderView, id: string) {
    return view.containerEl.querySelector<HTMLElement>(
      `[data-zpr-part="tool"][data-tool="${CSS.escape(id)}"]`,
    );
  }
  function toolInHand(view: PagePdfReaderView): string | null {
    const pressed = view.containerEl.querySelector<HTMLElement>(
      '[data-zpr-part="tool"][aria-pressed="true"]',
    );
    return pressed?.dataset.tool ?? null;
  }
  async function takeTool(view: PagePdfReaderView, id: string) {
    if (!toolButton(view, id)) press(readerPart(view, "tools"), "Tools");
    const button = await until(`the tool ${id}`, () => toolButton(view, id));
    if (toolInHand(view) !== id) press(button, `the tool ${id}`);
    await until(`the tool ${id} to be taken`, () => toolInHand(view) === id);
  }
  async function openToolPanel(view: PagePdfReaderView, id: string) {
    await takeTool(view, id);
    press(toolButton(view, id), `the tool ${id} again`);
    return until(`the panel of the tool ${id}`, () =>
      view.containerEl.doc.querySelector<HTMLElement>(
        "[data-zpr-part='tool-panel'] [data-zpr-part='tool-options'] .zt-root",
      ),
    );
  }
  async function putDownTool(view: PagePdfReaderView, id: string) {
    if (toolInHand(view) !== id) return;
    press(readerPart(view, "tools-done"), "Done");
    await until(`the tool ${id} to be put down`, () => toolInHand(view) !== id);
  }
  function pageContainer(view: PagePdfReaderView) {
    return view.reader!.container;
  }
  function x11WindowId(win: BackgroundWindow) {
    return `0x${win.getNativeWindowHandle().readUInt32LE(0).toString(16)}`;
  }
  function herbstclient(...args: string[]) {
    const { execFileSync } =
      require("node:child_process") as typeof import("node:child_process");
    execFileSync("herbstclient", args);
  }
  function activateLeafWindow(leaf: WorkspaceLeaf) {
    return activateWindow(leaf.getContainer());
  }
  function activateMainWindow() {
    return activateWindow(app.workspace.rootSplit);
  }
  function moveTab(leaf: WorkspaceLeaf, group: TabGroup) {
    (leaf.parent as TabGroup).removeChild(leaf);
    group.insertChild(-1, leaf);
    group.selectTab(leaf);
  }
  async function activateWindow(owner: WorkspaceContainer) {
    if (process.env.ZOTLIT_RUN_CONTAINER) {
      const win = owner.win as Window & typeof globalThis;
      const remote = win.require(
        "@electron/remote",
      ) as typeof import("@electron/remote");
      herbstclient("jumpto", x11WindowId(remote.getCurrentWindow()));
    } else {
      owner.focus();
    }
    await until(
      "the selected window to receive focus",
      () => owner.doc.hasFocus() && activeWindow === owner.win,
      5000,
    );
  }
  function showBehind(win: BackgroundWindow) {
    if (process.env.ZOTLIT_RUN_CONTAINER) {
      if (win.isMinimized()) {
        herbstclient(
          "set_attr",
          `clients.${x11WindowId(win)}.minimized`,
          "false",
        );
      } else {
        win.show();
      }
      return;
    }
    if (process.platform !== "darwin") {
      win.showInactive();
      return;
    }
    if (!win.isMinimized()) {
      win.showInactive();
      win.blur();
      return;
    }
    const opacity = win.getOpacity();
    win.setOpacity(0);
    win.once("restore", () => {
      win.blur();
      setTimeout(() => win.setOpacity(opacity), 100);
    });
    win.showInactive();
  }
  function annotationLinkTools(getServices: () => E2eServices) {
    const sleep = (milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
    const deadline = () => Temporal.Now.instant().add({ seconds: 15 });
    const past = (end: Temporal.Instant) =>
      Temporal.Instant.compare(Temporal.Now.instant(), end) > 0;
    function within<T>(
      promise: Promise<T>,
      end: Temporal.Instant,
      what: string,
    ): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(what)),
          Math.max(0, Temporal.Now.instant().until(end).total("milliseconds")),
        );
      });
      return Promise.race([promise, late]).finally(() => clearTimeout(timer));
    }
    async function until<T>(
      found: () => T,
      what: () => string,
    ): Promise<NonNullable<Exclude<T, false | 0 | "">>> {
      for (const end = deadline(); ; await sleep(100)) {
        const value = found();
        if (value) return value as NonNullable<Exclude<T, false | 0 | "">>;
        if (past(end)) throw new Error(what());
      }
    }
    function restoreLedger(
      cleanup: AsyncDisposableStack,
      saved?: string,
    ): void {
      const savedLedger =
        saved ??
        JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null);
      cleanup.defer(async () => {
        if (
          JSON.stringify(app.loadLocalStorage("zotlit-use-ledger") ?? null) ===
          savedLedger
        )
          return;
        app.workspace.requestActiveLeafEvents.run();
        const old = getServices();
        await app.plugins.disablePlugin("zotlit");
        const stillOpen = () =>
          !old.bridge.closed() ||
          old.bridge.runSync(old.pdfAnnotationEditor.bindings).length > 0;
        for (let i = 0; i < 200 && stillOpen(); i++) await sleep(25);
        if (stillOpen()) throw new Error("The ZotLit services did not close");
        app.saveLocalStorage("zotlit-use-ledger", JSON.parse(savedLedger));
        await app.plugins.enablePlugin("zotlit");
        const fresh = getServices();
        const restored = JSON.stringify(
          app.loadLocalStorage("zotlit-use-ledger") ?? null,
        );
        if (restored !== savedLedger)
          throw new Error(`The Use Ledger came back changed: ${restored}`);
        await within(
          fresh.bridge.runPromise(fresh.attachmentResolver.indexed),
          deadline(),
          "The Attachment index was not built again",
        );
      });
    }
    async function draft(
      cleanup: AsyncDisposableStack,
      { notePath, content }: { notePath: string; content: string },
    ) {
      const layout = app.workspace.getLayout();
      cleanup.defer(() => app.workspace.changeLayout(layout));
      const file = await app.vault.create(notePath, content);
      cleanup.defer(() => app.vault.delete(file));
      const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), async (leaf) => {
        await (leaf.view as LinkMarkdownView).save?.();
        leaf.detach();
      });
      await leaf.setViewState({
        type: "markdown",
        state: { file: file.path, mode: "source", source: false },
        active: true,
      });
      return {
        file,
        leaf,
        view: leaf.view as LinkMarkdownView,
      };
    }
    async function inlineProfile(
      cleanup: AsyncDisposableStack,
      { template, suffix }: { template: string; suffix: string },
    ) {
      const services = getServices();
      const profilePath = services.bridge.runSync(
        services.profile.defaultDocumentPath,
      );
      const existing = app.vault.getFileByPath(profilePath);
      const original = existing
        ? await app.vault.read(existing)
        : services.bridge.runSync(services.profile.getBuiltInSource);
      const header = "--- zotlit:annotation ---";
      if (!original.includes(header))
        throw new Error("The default profile has no annotation section");
      if (!original.includes("{%"))
        throw new Error("The default profile does not render through Liquid");
      const inline =
        original.slice(0, original.indexOf(header) + header.length) + suffix;
      if (existing) {
        cleanup.defer(async () => {
          await app.vault.modify(existing, original);
          await services.bridge.runPromise(services.template.refresh);
        });
        await app.vault.modify(existing, inline);
      } else {
        const folder = profilePath.slice(0, profilePath.lastIndexOf("/"));
        if (folder && !app.vault.getFolderByPath(folder)) {
          cleanup.defer(async () => {
            const made = app.vault.getFolderByPath(folder);
            if (made && made.children.length === 0)
              await app.vault.delete(made);
          });
          await app.vault.createFolder(folder);
        }
        cleanup.defer(async () => {
          const made = app.vault.getFileByPath(profilePath);
          if (made) await app.vault.delete(made);
          await services.bridge.runPromise(services.template.refresh);
        });
        await app.vault.create(profilePath, inline);
      }
      await services.bridge.runPromise(services.template.refresh);
      await until(
        () =>
          services.bridge
            .runSync(services.template.getLoadedDocumentSource(profilePath))
            ?.includes(template),
        () => "The inline annotation template did not load",
      );
    }
    function applySettings(
      cleanup: AsyncDisposableStack,
      changes: LinkSettings,
    ): void {
      const services = getServices();
      for (const key of Object.keys(changes) as (keyof typeof changes)[]) {
        const was = services.bridge.runSync(services.settings.current)[key];
        cleanup.defer(() => {
          services.bridge.runSync(services.settings.update({ [key]: was }));
        });
        services.bridge.runSync(
          services.settings.update({ [key]: changes[key] }),
        );
      }
    }
    async function showNote(
      cleanup: AsyncDisposableStack,
      {
        notePath,
        content,
        gesture,
      }: {
        notePath: string;
        content: string;
        gesture: LinkGesture;
      },
    ) {
      const file = await app.vault.create(notePath, content);
      cleanup.defer(() => app.vault.delete(file));
      const leaf = cleanup.adopt(app.workspace.getLeaf("tab"), (leaf) =>
        leaf.detach(),
      );
      const state =
        gesture === "reading"
          ? { mode: "preview" }
          : { mode: "source", source: gesture === "source" };
      await leaf.setViewState({
        type: "markdown",
        state: { file: file.path, ...state },
        active: true,
      });
      app.workspace.setActiveLeaf(leaf, { focus: true });
      const view = leaf.view as LinkMarkdownView;
      if (gesture !== "reading")
        view.editor.setCursor({ line: view.editor.lastLine(), ch: 0 });
      return { file, leaf, view };
    }
    async function linkTarget(
      view: LinkMarkdownView,
      {
        url,
        gesture,
        linkText,
      }: {
        url: string;
        gesture: LinkGesture;
        linkText: string;
      },
    ) {
      const find = () => {
        if (gesture === "reading")
          return [
            ...view.previewMode.containerEl.querySelectorAll<HTMLAnchorElement>(
              "a.external-link",
            ),
          ].find((a) => a.getAttribute("href") === url);
        if (gesture === "properties")
          return [
            ...(view.metadataEditor?.containerEl.querySelectorAll<HTMLElement>(
              ".metadata-link-inner.external-link",
            ) ?? []),
          ].find((link) => link.dataset.href === url);
        const selector =
          gesture === "live-preview" ? ".cm-link .cm-underline" : ".cm-link";
        return [
          ...view.editor.cm.contentDOM.querySelectorAll<HTMLElement>(selector),
        ].find((el) => el.textContent === linkText);
      };
      const link = await until(
        find,
        () => `The link did not render in ${gesture}`,
      );
      link.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
      const box = link.getClientRects()[0]!;
      const x = box.left + Math.min(box.width / 2, 12),
        y = box.top + box.height / 2;
      const hit = link.ownerDocument.elementFromPoint(x, y);
      if (!hit || !(hit === link || link.contains(hit)))
        throw new Error(
          `The link is covered by ${hit?.outerHTML.slice(0, 120) ?? "nothing"}`,
        );
      return { link, x, y };
    }
    async function landedIn(
      leaf: WorkspaceLeaf,
      mark: string | null,
      pageNumber: number | null,
    ) {
      const services = getServices();
      const bindingOf = () =>
        services.bridge.runSync(
          services.pdfAnnotationEditor.bindingFor(leaf.view),
        );
      const reader = await until(
        () => readerHandle.readerOf(leaf.view),
        () => "The leaf has no reader",
      );
      await reader.whenReady();
      await (
        await until(bindingOf, () => "The leaf has no binding")
      ).refreshed;
      const selected = () => [
        ...new Set(
          [
            ...reader.container.querySelectorAll<HTMLElement>(
              "[data-zotero-annotation-key].is-selected",
            ),
          ].map((el) => el.dataset.zoteroAnnotationKey!),
        ),
      ];
      await until(
        () =>
          (mark === null || selected().join() === mark) &&
          (pageNumber === null ||
            reader.state.get().pageIndex + 1 === pageNumber),
        () =>
          `The leaf did not land on ${mark ?? "no Annotation"} at page ${pageNumber ?? "any"}`,
      );
      await reader.settled();
      return {
        viewType: leaf.view.getViewType(),
        page: reader.state.get().pageIndex + 1,
        selected: selected(),
        attachment: bindingOf()!.historyAttachment,
      };
    }
    return {
      sleep,
      deadline,
      past,
      within,
      until,
      landedIn,
      restoreLedger,
      draft,
      inlineProfile,
      applySettings,
      showNote,
      linkTarget,
    };
  }

  async function revealQueryView({ path, kind }: NoteQueryView) {
    const leaves = app.workspace
      .getLeavesOfType("markdown")
      .filter((l) => (l.view as LinkMarkdownView).file?.path === path);
    const leaf =
      leaves.find((l) => l === app.workspace.getMostRecentLeaf()) ?? leaves[0];
    if (!leaf) throw new Error(`Cannot reveal: note not open: ${path}`);
    const view = leaf.view as LinkMarkdownView & {
      previewMode: {
        renderer: { sections: { el: HTMLElement; lines: number }[] };
      };
    };
    const lines = view.data.split("\n");
    // oxlint-disable-next-line zotlit-regex/dynamic-pattern -- page code has no imports, so the pattern of the note kind arrives as text
    const opens = new RegExp(kind.opens);
    const from = lines.flatMap((text, index) =>
      opens.test(text) ? [index] : [],
    )[kind.index];
    if (from === undefined)
      throw new Error(`Cannot reveal: no ${kind.name} in ${path}`);
    let to = from;
    if (kind.closes !== null) {
      // oxlint-disable-next-line zotlit-regex/dynamic-pattern -- page code has no imports, so the pattern of the note kind arrives as text
      const closes = new RegExp(kind.closes);
      to = lines.findIndex((text, index) => index > from && closes.test(text));
      if (to === -1) to = lines.length - 1;
    }
    const lineOf = (el: HTMLElement) => {
      if (view.getMode() === "source") {
        const cm = view.editor.cm;
        if (!cm.contentDOM.contains(el)) return null;
        return cm.state.doc.lineAt(cm.posAtDOM(el)).number - 1;
      }
      let start = 0;
      for (const section of view.previewMode.renderer.sections) {
        if (section.el.contains(el))
          return Math.max(start, Math.min(from, start + section.lines - 1));
        start += section.lines;
      }
      return null;
    };
    const viewOf = (el: QueryViewElement) =>
      el.zotlitQueryView
        ? el
        : el.querySelector<QueryViewElement>(".block-language-zotquery");
    const drawn = () =>
      [...view.containerEl.querySelectorAll<QueryViewElement>(kind.selector)]
        .filter(
          (el) =>
            el.isShown() &&
            (kind.src === null || el.getAttribute("src") === kind.src) &&
            viewOf(el)?.zotlitQueryView != null,
        )
        .find((el) => {
          const line = lineOf(el);
          return line !== null && line >= from && line <= to;
        });
    const end = Temporal.Now.instant().epochMilliseconds + 10_000;
    for (;;) {
      const el = drawn();
      if (el) {
        const host = viewOf(el);
        await host!.zotlitQueryView!.settled;
        if (host!.isConnected && host!.isShown()) return host!;
      }
      if (Temporal.Now.instant().epochMilliseconds > end)
        throw new Error(
          `Not drawn: ${kind.name} in ${path} (${view.getMode()}, lines ${
            from
          }-${to})`,
        );
      if (view.getMode() === "preview")
        view.setEphemeralState({ scroll: from });
      else {
        const editor = view.editor;
        if (
          editor
            .listSelections()
            .some(
              ({ anchor, head }) =>
                Math.max(anchor.line, head.line) >= from &&
                Math.min(anchor.line, head.line) <= to,
            )
        ) {
          const off =
            to < editor.lastLine()
              ? { line: to + 1, ch: 0 }
              : { line: Math.max(from - 1, 0), ch: 0 };
          editor.setCursor(off);
        }
        const at = { line: from, ch: 0 };
        editor.scrollIntoView({ from: at, to: at }, true);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  function json<T>(text: string): T {
    const value: unknown = JSON.parse(text);
    return value as T;
  }

  return {
    json,
    observeFor,
    reader: readerHandle,
    leavesOfType,
    measure,
    waitFor,
    pendingWait,
    input,
    pressKey: input.pressCdpKey,
    settingRow,
    scratch,
    revealQueryView,
    annotationLinkTools,
    menuEvent,
    installAnnotationPreparation,
    resetAnnotationPreparation,
    restoreAnnotationPreparation,
    annotationOpenSubpath,
    workbench,
    fieldsPopover,
    fieldsDock,
    previewPanel,
    itemRow,
    tabStripInsets,
    workbenchSurfaces,
    pdfView,
    pdfReader,
    clientOfFirstPage,
    readerPart,
    toolButton,
    toolInHand,
    openToolPanel,
    takeTool,
    putDownTool,
    pageContainer,
    activateLeafWindow,
    activateMainWindow,
    moveTab,
    showBehind,
    press,
    until,
    stands,
    valueOf,
    labelledInput,
    pick,
    fire,
    tap,
    hideSidebars,
    trusted,
    openToolbarPopover,
    closeToolbarPopover,
    closePopovers,
    menu,
    windowDocuments,
    openTabs,
    popupEditor,
    pickQueryView,
    listAnnotations,
  };
}
