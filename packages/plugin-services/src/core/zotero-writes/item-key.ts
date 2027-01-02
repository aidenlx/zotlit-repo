import { parseIndexedKey } from "@zotlit/zotero-types/keys";

const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

export const newItemKey = (
  randomBelow: (count: number) => number = (count) =>
    Math.floor(Math.random() * count),
) =>
  Array.from(
    { length: 8 },
    () => KEY_CHARACTERS[randomBelow(KEY_CHARACTERS.length)],
  ).join("");

export const itemKeyOf = (indexedKey: string) =>
  parseIndexedKey(indexedKey)?.key ?? indexedKey;
