import type { WorkbenchDocumentKind } from "#core/document/index.ts";
import type { WorkbenchViewState } from "#obsidian/workbench-ui/index.tsx";
import { Effect } from "effect";

import type { SavedWorkbench } from "./model.ts";

import { applyDocumentKindDefaults } from "#obsidian/workbench-ui/index.tsx";

export function restoredStateChanged(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) !== JSON.stringify(after);
}

export function restoredWorkbenchView(
  current: WorkbenchViewState,
  saved: SavedWorkbench,
  options: {
    readonly kind: WorkbenchDocumentKind;
    readonly defaultProfile: boolean;
    readonly partialContext?: WorkbenchViewState["root"];
  },
): WorkbenchViewState {
  if (options.kind !== "profile")
    return applyDocumentKindDefaults(
      current,
      options.kind,
      options.partialContext,
    );

  let next = applyDocumentKindDefaults(current, "profile");
  if (saved.tab !== null) {
    const tab =
      saved.tab === "match" && options.defaultProfile ? "note" : saved.tab;
    next = { ...next, tab };
  }
  if (saved.root !== null && saved.root !== "citation")
    next = { ...next, root: saved.root };
  else if (saved.tab !== null)
    next = {
      ...next,
      root:
        next.tab === "annotation"
          ? "annotation"
          : next.tab === "name"
            ? "filename"
            : "note",
    };
  if (saved.advanced !== null) next = { ...next, advanced: saved.advanced };
  return next;
}

export function restoredWorkbenchItem(
  current: WorkbenchViewState["item"],
  indexedKey: SavedWorkbench["itemIndexedKey"],
): WorkbenchViewState["item"] | undefined {
  if (indexedKey === undefined) return undefined;
  if (indexedKey === null) return null;
  return current?.id === indexedKey ? current : { id: indexedKey, title: null };
}

export function restoreWorkbenchItemBeforeBase<A, E, R>(
  options: {
    readonly current: WorkbenchViewState["item"];
    readonly indexedKey: SavedWorkbench["itemIndexedKey"];
    readonly apply: (item: WorkbenchViewState["item"]) => void;
  },
  restoreBase: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.sync(() => {
    const item = restoredWorkbenchItem(options.current, options.indexedKey);
    if (item !== undefined) options.apply(item);
  }).pipe(Effect.andThen(restoreBase));
}
