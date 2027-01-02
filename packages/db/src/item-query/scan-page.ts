import { Effect } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";
import { scanPage } from "./sql/scanPage.sql";
import { universeRows } from "./sql/universeRows.sql";

import { jsonList } from "#queries/_shared.ts";

export const SCAN_PAGE_SIZE = 500;
export const ITEM_ID_WINDOW_SIZE = 2_000;

export interface ItemIdWindow {
  readonly afterItemID: number;
  readonly throughItemID: number;
}

export const itemIdWindow = (afterItemID: number): ItemIdWindow => ({
  afterItemID,
  throughItemID: afterItemID + ITEM_ID_WINDOW_SIZE,
});

export interface ScanRow {
  itemID: number;
  key: string;
  itemType: string;
  dateAdded: number | null;
  dateModified: number | null;
}

interface ParentColumns {
  parentItemID: number | null;
  parentKey: string;
  parentItemType: string;
  parentDateAdded: number | null;
  parentDateModified: number | null;
}

type ChildRow<Row, Parent> = Omit<Row, keyof ParentColumns> & {
  itemType: string;
  parent: Parent;
};

export function childRow<Row extends ParentColumns & { parentItemID: number }>(
  itemType: string,
  row: Row,
): ChildRow<Row, ScanRow>;
export function childRow<Row extends ParentColumns>(
  itemType: string,
  row: Row,
): ChildRow<Row, ScanRow | null>;
export function childRow<Row extends ParentColumns>(
  itemType: string,
  {
    parentItemID,
    parentKey,
    parentItemType,
    parentDateAdded,
    parentDateModified,
    ...row
  }: Row,
): ChildRow<Row, ScanRow | null> {
  const parent =
    parentItemID === null
      ? null
      : {
          itemID: parentItemID,
          key: parentKey,
          itemType: parentItemType,
          dateAdded: parentDateAdded,
          dateModified: parentDateModified,
        };
  return { ...row, itemType, parent };
}

export interface ScanPage {
  readonly libraryID: number;
  readonly afterItemID?: number;
  readonly size?: number;
}

export const scanPageParams = ({
  libraryID,
  afterItemID = 0,
  size = SCAN_PAGE_SIZE,
}: ScanPage) => ({
  libraryID,
  ...itemIdWindow(afterItemID),
  limit: Math.min(size, SCAN_PAGE_SIZE),
});

export function readScanPage(
  page: ScanPage,
): Effect.Effect<ScanRow[], ItemQueryReaderError, ItemQueryDatabase> {
  return readRows("scan-page", scanPage(scanPageParams(page)));
}

export function readUniverseRows(chunk: {
  libraryID: number;
  itemIDs: readonly number[];
}): Effect.Effect<ScanRow[], ItemQueryReaderError, ItemQueryDatabase> {
  const { libraryID, itemIDs } = chunk;
  if (itemIDs.length > SCAN_PAGE_SIZE) {
    return cannotFail(
      `Item Query reads a universe in chunks of at most ${SCAN_PAGE_SIZE} Item IDs`,
      new RangeError(
        `A universe chunk holds at most ${SCAN_PAGE_SIZE} Item IDs, not ${itemIDs.length}.`,
      ),
    );
  }
  if (itemIDs.length === 0) return Effect.succeed([]);
  return readRows(
    "universe-rows",
    universeRows({ libraryID, itemIDs: jsonList(itemIDs) }),
  );
}
