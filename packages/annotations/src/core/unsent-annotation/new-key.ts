import type { Brand } from "effect";

import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

export type NewAnnotationKey = string & Brand.Brand<"NewAnnotationKey">;

const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

export function newAnnotationKey(
  randomBelow: (count: number) => number,
  groupID: number | null,
): NewAnnotationKey {
  const key = Array.from(
    { length: 8 },
    () => KEY_CHARACTERS[randomBelow(KEY_CHARACTERS.length)],
  ).join("");
  return formatIndexedKey(key, groupID) as NewAnnotationKey;
}

export function randomAnnotationKey(attachmentKey: string): NewAnnotationKey {
  return newAnnotationKey(
    (count) => Math.floor(Math.random() * count),
    parseIndexedKey(attachmentKey)?.groupID ?? null,
  );
}
