import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { readRows } from "./database.ts";
import { HYDRATE_CHUNK_SIZE } from "./hydrate-chunk.ts";
import type { ScanRow } from "./scan-page.ts";
import { childRow, SCAN_PAGE_SIZE } from "./scan-page.ts";
import { itemNotes } from "./sql/queries.gen.ts";

import { jsonList } from "#queries/_shared.ts";

export interface NoteScanRow extends ScanRow {
  libraryID: number;
  title: string | null;
  parent: ScanRow;
}

export function readItemNotes(itemIDs: readonly number[], after?: NoteScanRow) {
  if (itemIDs.length > HYDRATE_CHUNK_SIZE)
    return cannotFail(
      `Item Query reads child notes in relation chunks of at most ${HYDRATE_CHUNK_SIZE} parent IDs`,
      new RangeError("A relation chunk holds at most 250 parent IDs."),
    );
  if (itemIDs.length === 0) return Effect.succeed([] as NoteScanRow[]);
  return readRows(
    "item-notes",
    itemNotes({
      itemIDs: jsonList(itemIDs),
      afterParentID: after?.parent.itemID ?? 0,
      afterKey: after?.key ?? "",
      afterItemID: after?.itemID ?? 0,
      limit: SCAN_PAGE_SIZE,
    }),
    (row): NoteScanRow => childRow("note", row),
  );
}
