import { around } from "monkey-around";
import type { HistoryEntry, LeafHistory, Plugin, Workspace } from "obsidian";
import { WorkspaceLeaf } from "obsidian";

import { fileOf } from "./kept.ts";

const KEY = "zotlit-reader:history";

export function withPlace(entry: HistoryEntry, page: string): HistoryEntry {
  const { state, eState } = entry;
  return {
    ...entry,
    title: `${entry.title} · ${page}`,
    state: { ...state, state: { ...state.state, place: eState.place } },
  };
}

export function historyToSave(
  history: LeafHistory,
  types: ReadonlySet<string>,
) {
  const ours = (entry: HistoryEntry) => types.has(entry.state.type);
  return history.backHistory.some(ours) || history.forwardHistory.some(ours)
    ? history
    : null;
}

export function restoreHistory(
  current: LeafHistory,
  saved: unknown,
): LeafHistory | null {
  if (current.backHistory.length > 0 || current.forwardHistory.length > 0)
    return null;
  if (!saved || typeof saved !== "object") return null;
  const { backHistory, forwardHistory } = saved as Partial<LeafHistory>;
  if (!Array.isArray(backHistory) || !Array.isArray(forwardHistory))
    return null;
  return { backHistory, forwardHistory };
}

export function withoutFile(
  history: LeafHistory,
  path: string,
): LeafHistory | null {
  const stays = (entry: HistoryEntry) => fileOf(entry.state.state) !== path;
  const { backHistory, forwardHistory } = history;
  if (backHistory.every(stays) && forwardHistory.every(stays)) return null;
  return {
    backHistory: backHistory.filter(stays),
    forwardHistory: forwardHistory.filter(stays),
  };
}

export function registerHistory(
  plugin: Plugin,
  types: ReadonlySet<string>,
): void {
  const { workspace } = plugin.app;
  if (
    typeof WorkspaceLeaf.prototype.serialize !== "function" ||
    typeof workspace.deserializeLayout !== "function"
  )
    return;
  plugin.register(
    around(WorkspaceLeaf.prototype, {
      serialize: (original) =>
        function (this: WorkspaceLeaf) {
          const layout = original.call(this);
          if (historyToSave(this.history, types))
            layout[KEY] = this.history.serialize();
          return layout;
        },
    }),
  );
  plugin.register(
    around(workspace, {
      deserializeLayout: (original) =>
        async function (this: Workspace, layout, side) {
          const item = await original.call(this, layout, side);
          if (item instanceof WorkspaceLeaf) {
            const saved = restoreHistory(item.history, layout[KEY]);
            if (saved) item.history.deserialize(saved);
          }
          return item;
        },
    }),
  );
  plugin.registerEvent(
    plugin.app.vault.on("delete", (file) => {
      if (!file.path.toLowerCase().endsWith(".pdf")) return;
      workspace.iterateAllLeaves((leaf) => {
        const current = leaf.getViewState();
        const open =
          types.has(current.type) && fileOf(current.state) === file.path;
        if (!open && !historyToSave(leaf.history, types)) return;
        const prune = () => {
          const remaining = withoutFile(leaf.history, file.path);
          if (!remaining) return;
          leaf.history.deserialize(remaining);
          void workspace.requestSaveLayout();
        };
        prune();
        // FileView.onDelete calls Back, which pushes the deleted file onto Forward.
        if (open) queueMicrotask(prune);
      });
    }),
  );
}
