import {
  itemHydrationSizes,
  getItemsByKey,
  resolveIndexedKeyLibraries,
} from "@zotlit/db";
import type { Item, ZoteroDatabase } from "@zotlit/db";
import { onlineReadLimits } from "@zotlit/shared/worker-memory";

import { ReadTooLarge } from "#contract/db-unavailable.ts";

const smallerPage = (maximumItemKeys: number) =>
  ReadTooLarge.make({
    reason: maximumItemKeys === 0 ? "record" : "request",
    maximumItemKeys,
  });

function checkKeyCount(indexedKeys: readonly string[], budgetBytes?: number) {
  const maxKeys = onlineReadLimits.hydrationKeys;
  if (budgetBytes !== undefined && indexedKeys.length > maxKeys)
    throw smallerPage(maxKeys);
}

interface KeyTarget {
  readonly indexedKey: string;
  readonly libraryID: number;
  readonly key: string;
}

/** Where each Indexed Key points, without the ones that name no Library. */
export function keyTargets(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
): KeyTarget[] {
  return resolveIndexedKeyLibraries(client, indexedKeys).flatMap(
    (library, index) =>
      library ? [{ indexedKey: indexedKeys[index]!, ...library }] : [],
  );
}

/** The row of each target that has one, by its Indexed Key, from one read for each Library. */
export function rowsByIndexedKey<Row extends { readonly key: string }>(
  targets: readonly KeyTarget[],
  read: (libraryID: number, keys: string[]) => readonly Row[],
): Map<string, Row> {
  const found = new Map(
    [...Map.groupBy(targets, ({ libraryID }) => libraryID)].map(
      ([libraryID, group]) => {
        const keys = group.map(({ key }) => key);
        const rows = read(libraryID, keys);
        return [libraryID, new Map(rows.map((row) => [row.key, row]))];
      },
    ),
  );
  return new Map(
    targets.flatMap(({ indexedKey, libraryID, key }) => {
      const row = found.get(libraryID)?.get(key);
      return row ? [[indexedKey, row]] : [];
    }),
  );
}

function pageCosts(client: ZoteroDatabase, targets: readonly KeyTarget[]) {
  const rows = rowsByIndexedKey(targets, (libraryID, keys) =>
    itemHydrationSizes(client, libraryID, keys),
  );
  return new Map([...rows].map(([key, { bytes }]) => [key, bytes]));
}

export function hydrationPageCosts(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
  budgetBytes?: number,
): Map<string, number> {
  checkKeyCount(indexedKeys, budgetBytes);
  return pageCosts(client, keyTargets(client, indexedKeys));
}

export function itemsByIndexedKeys(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
  budgetBytes?: number,
): Map<string, Item> {
  checkKeyCount(indexedKeys, budgetBytes);
  const targets = keyTargets(client, indexedKeys);
  if (budgetBytes !== undefined) {
    let estimated = 0;
    for (const bytes of pageCosts(client, targets).values()) estimated += bytes;
    if (estimated > onlineReadLimits.hydrationBytes)
      throw smallerPage(
        indexedKeys.length === 1
          ? 0
          : Math.max(1, Math.floor(indexedKeys.length / 2)),
      );
  }
  return rowsByIndexedKey(targets, (libraryID, keys) =>
    getItemsByKey(client, keys, { libraryID }),
  );
}
