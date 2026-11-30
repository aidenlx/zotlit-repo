import {
  itemHydrationSizes,
  getItemsByKey,
  resolveIndexedKeyLibrary,
} from "@zotlit/db";
import type { GroupIDMemo, Item, ZoteroDatabase } from "@zotlit/db";
import { onlineReadLimits } from "@zotlit/shared/worker-memory";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { ReadTooLarge } from "#contract/db-unavailable.ts";

const smallerPage = (maximumItemKeys: number) =>
  new ReadTooLarge({
    reason: maximumItemKeys === 0 ? "record" : "request",
    maximumItemKeys,
  });

function groupKeys(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
  budgetBytes?: number,
) {
  if (budgetBytes !== undefined) {
    const maxKeys = onlineReadLimits.hydrationKeys;
    if (indexedKeys.length > maxKeys) throw smallerPage(maxKeys);
  }
  const libraryByGroupID = new Map<number | null, number | null>();
  const groupIDMemo: GroupIDMemo = new Map();
  const requested: { indexedKey: string; libraryID: number; key: string }[] =
    [];
  const keysByLibrary = new Map<number, string[]>();
  for (const indexedKey of indexedKeys) {
    const parsed = parseIndexedKey(indexedKey);
    if (!parsed) continue;
    if (!libraryByGroupID.has(parsed.groupID)) {
      libraryByGroupID.set(
        parsed.groupID,
        resolveIndexedKeyLibrary(client, indexedKey)?.libraryID ?? null,
      );
    }
    const libraryID = libraryByGroupID.get(parsed.groupID);
    if (libraryID == null) continue;
    groupIDMemo.set(libraryID, parsed.groupID);
    requested.push({ indexedKey, libraryID, key: parsed.key });
    const keys = keysByLibrary.get(libraryID);
    if (keys) keys.push(parsed.key);
    else keysByLibrary.set(libraryID, [parsed.key]);
  }
  return { requested, keysByLibrary, groupIDMemo };
}

function pageCosts(
  client: ZoteroDatabase,
  grouped: ReturnType<typeof groupKeys>,
) {
  const costs = new Map<number, Map<string, number>>();
  for (const [libraryID, keys] of grouped.keysByLibrary) {
    costs.set(
      libraryID,
      new Map(
        itemHydrationSizes(client, libraryID, keys).map((row) => [
          row.key,
          Number(row.bytes),
        ]),
      ),
    );
  }
  const sizes = new Map<string, number>();
  for (const { indexedKey, libraryID, key } of grouped.requested) {
    const bytes = costs.get(libraryID)?.get(key);
    if (bytes !== undefined) sizes.set(indexedKey, bytes);
  }
  return sizes;
}

export function hydrationPageCosts(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
  budgetBytes?: number,
) {
  return pageCosts(client, groupKeys(client, indexedKeys, budgetBytes));
}

export function itemsByIndexedKeys(
  client: ZoteroDatabase,
  indexedKeys: readonly string[],
  budgetBytes?: number,
): Map<string, Item> {
  const grouped = groupKeys(client, indexedKeys, budgetBytes);
  const { requested, keysByLibrary, groupIDMemo } = grouped;
  if (budgetBytes !== undefined) {
    let estimated = 0;
    for (const bytes of pageCosts(client, grouped).values()) estimated += bytes;
    if (estimated > onlineReadLimits.hydrationBytes)
      throw smallerPage(
        indexedKeys.length === 1
          ? 0
          : Math.max(1, Math.floor(indexedKeys.length / 2)),
      );
  }
  const found = new Map<number, Map<string, Item>>();
  for (const [libraryID, keys] of keysByLibrary) {
    found.set(
      libraryID,
      new Map(
        getItemsByKey(client, keys, { libraryID, memo: groupIDMemo }).map(
          (item) => [item.key, item],
        ),
      ),
    );
  }
  const items = new Map<string, Item>();
  for (const { indexedKey, libraryID, key } of requested) {
    const item = found.get(libraryID)?.get(key);
    if (item) items.set(indexedKey, item);
  }
  return items;
}
