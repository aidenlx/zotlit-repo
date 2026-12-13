import { Effect } from "effect";
import { around } from "monkey-around";
import type { App, EmptyView, PlatformInternals } from "obsidian";
import { Platform, setIcon, setTooltip } from "obsidian";

import { disposable } from "@zotlit/obsidian-kit/disposables.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { composing } from "@zotlit/ui/ime.ts";

const ACTION_CLASS = "zt-empty-state-new-query";

// A New Tab uses the leaf's own empty view, which builds its actions again on each
// open. Probe that private view by its structure.
function isEmptyView(view: unknown): view is EmptyView {
  return (
    view instanceof Object &&
    (view as Partial<EmptyView>).getViewType?.() === "empty" &&
    ((view as Partial<EmptyView>).actionListEl?.instanceOf(HTMLElement) ??
      false) &&
    typeof (view as Partial<EmptyView>).onOpen === "function"
  );
}

interface EmptyTabHost extends Pick<App, "internalPlugins" | "hotkeyManager"> {
  workspace: {
    iterateAllLeaves(
      callback: (leaf: { view: unknown; _empty?: unknown }) => void,
    ): void;
  };
}

function anyEmptyView(app: EmptyTabHost): EmptyView | null {
  let found: EmptyView | null = null;
  app.workspace.iterateAllLeaves((leaf) => {
    if (!found && isEmptyView(leaf._empty)) found = leaf._empty;
  });
  return found;
}

export interface EmptyViewAction {
  commandId: string;
  run: (event: MouseEvent | KeyboardEvent) => void;
}

function actionOf(view: EmptyView): HTMLElement | null {
  return view.actionListEl.querySelector(`.${ACTION_CLASS}`);
}

// The native actions depend on the enabled core plugins and on whether the vault
// is empty.
function afterNewPills(app: EmptyTabHost, list: HTMLElement): Element | null {
  const newPills =
    1 +
    Number(Boolean(app.internalPlugins.getEnabledPluginById("bases"))) +
    Number(Boolean(app.internalPlugins.getEnabledPluginById("canvas")));
  return list.children.item(newPills);
}

function addAction(
  app: EmptyTabHost,
  view: EmptyView,
  { commandId, run, signal }: EmptyViewAction & { signal: AbortSignal },
): void {
  if (actionOf(view)) return;
  const list = view.actionListEl;
  const label = m.empty_state_new_query();
  const before = afterNewPills(app, list);
  const button = list.createDiv({
    cls: [
      "text-icon-button",
      "tappable",
      "mod-pill",
      "empty-state-action",
      ACTION_CLASS,
    ],
    attr: { tabIndex: 0, role: "button" },
  });
  list.insertBefore(button, before);
  setIcon(button.createSpan("text-button-icon"), "list-filter");
  button.createSpan({ cls: "text-button-label", text: label });
  setTooltip(button, label);
  if ((Platform as typeof Platform & PlatformInternals).hasPhysicalKeyboard) {
    const hotkey = app.hotkeyManager.printHotkeyForCommand(commandId);
    if (hotkey)
      button.createSpan({ cls: "empty-state-hotkey", text: ` ${hotkey}` });
  }
  button.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      run(event);
    },
    { signal },
  );
  button.addEventListener(
    "keydown",
    (event) => {
      if (composing(event) || event.defaultPrevented) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      run(event);
    },
    { signal },
  );
}

function eachOpenEmptyView(
  app: EmptyTabHost,
  callback: (view: EmptyView) => void,
) {
  app.workspace.iterateAllLeaves((leaf) => {
    if (isEmptyView(leaf.view)) callback(leaf.view);
  });
}

export function installEmptyViewAction(
  app: EmptyTabHost,
  action: EmptyViewAction,
): Disposable {
  const anyInstance = anyEmptyView(app);
  if (!anyInstance) {
    Effect.runSyncWith(logServices)(
      Effect.logWarning(
        "No leaf holds an empty view; New Zotero query table is left off the empty tab",
      ).pipe(withLogCategory("views", "query-view", "empty-view")),
    );
    return new DisposableStack();
  }
  const installed = new AbortController();
  const add = (view: EmptyView) => {
    if (!installed.signal.aborted)
      addAction(app, view, { ...action, signal: installed.signal });
  };
  const uninstall = around(Object.getPrototypeOf(anyInstance) as EmptyView, {
    onOpen: (native) =>
      async function (this: EmptyView) {
        await native.call(this);
        add(this);
      },
  });
  eachOpenEmptyView(app, add);
  return disposable(() => {
    installed.abort();
    uninstall();
    // A leaf that shows another view keeps its empty view, with the button.
    app.workspace.iterateAllLeaves((leaf) => {
      for (const view of [leaf.view, leaf._empty])
        if (isEmptyView(view)) actionOf(view)?.remove();
    });
  });
}
