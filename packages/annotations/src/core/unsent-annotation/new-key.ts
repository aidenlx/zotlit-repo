import type { Brand } from "effect";

import { newItemKey } from "@zotlit/plugin-services/core/zotero-writes/item-key.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

export type NewAnnotationKey = string & Brand.Brand<"NewAnnotationKey">;

export function newAnnotationKey(
  randomBelow: (count: number) => number,
  groupID: number | null,
): NewAnnotationKey {
  return formatIndexedKey(newItemKey(randomBelow), groupID) as NewAnnotationKey;
}

export function randomAnnotationKey(attachmentKey: string): NewAnnotationKey {
  const groupID = parseIndexedKey(attachmentKey)?.groupID ?? null;
  return formatIndexedKey(newItemKey(), groupID) as NewAnnotationKey;
}
