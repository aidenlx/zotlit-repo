import { nanoid } from "nanoid";
import type { App } from "obsidian";
import type { DragEvent } from "react";

import type { PaperMenuItem } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";
import { itemSelectUri } from "@zotlit/zotero-types/uri";

import type { ItemActions } from "./item-actions.ts";

export const ITEM_DRAG_TYPE = "application/x-zotlit-item";

export interface ItemDragDeps {
  app: Pick<App, "workspace">;
  actions: Pick<ItemActions, "insertCitation" | "refuseCitation">;
}

export function createItemDrag(deps: ItemDragDeps) {
  let active: (() => void) | null = null;
  const drag = (
    {
      indexedKey,
      isStandalone,
    }: Pick<PaperMenuItem, "indexedKey" | "isStandalone">,
    event: Pick<DragEvent<HTMLElement>, "dataTransfer" | "currentTarget">,
  ): void => {
    active?.();
    const request = nanoid();
    const parsed = parseIndexedKey(indexedKey);
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(
      "text/plain",
      parsed ? itemSelectUri(parsed.key, parsed.groupID) : indexedKey,
    );
    event.dataTransfer.setData(ITEM_DRAG_TYPE, request);

    const { workspace } = deps.app;
    const win = event.currentTarget.win;
    const cleanup = () => {
      workspace.offref(dropRef);
      win.removeEventListener("dragend", cleanup);
      if (active === cleanup) active = null;
    };
    // oxlint-disable-next-line obsidianmd/editor-drop-paste -- handles only this view's own drag payload
    const dropRef = workspace.on("editor-drop", (dropEvent, editor, info) => {
      if (dropEvent.dataTransfer?.getData(ITEM_DRAG_TYPE) !== request) return;
      dropEvent.preventDefault();
      cleanup();
      if (isStandalone) return deps.actions.refuseCitation();
      const at = editor.cm.posAtCoords(
        { x: dropEvent.clientX, y: dropEvent.clientY },
        false,
      );
      deps.actions.insertCitation(indexedKey, { editor, info, at });
    });
    active = cleanup;
    win.addEventListener("dragend", cleanup, { once: true });
  };
  return Object.assign(drag, { cancel: () => active?.() });
}

export function refuseItemDrop(
  event: Pick<globalThis.DragEvent, "dataTransfer" | "preventDefault">,
): void {
  if (!event.dataTransfer?.types.includes(ITEM_DRAG_TYPE)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "none";
}
