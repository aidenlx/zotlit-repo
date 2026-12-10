import { regex } from "@zotlit/config/regex";

const ITEM_KEY = "[23456789A-NP-Z]{8}";
const ITEM_KEY_RE = regex(`^${ITEM_KEY}$`);

/**
 * The grammar of an Indexed Key. A group id has at most 15 digits, so each one
 * is a safe integer.
 */
export const INDEXED_KEY_RE = regex(`^(${ITEM_KEY})(?:g(\\d{1,15}))?$`);

export function isItemKey(value: string): boolean {
  return ITEM_KEY_RE.test(value);
}

export interface ParsedIndexedKey {
  key: string;
  groupID: number | null;
}

export function formatIndexedKey(
  key: string,
  groupID: number | null | undefined,
): string {
  return groupID == null ? key : `${key}g${groupID}`;
}

export function parseIndexedKey(indexedKey: string): ParsedIndexedKey | null {
  const match = INDEXED_KEY_RE.exec(indexedKey);
  if (!match) return null;
  const [, key, groupID] = match;
  return { key, groupID: groupID === undefined ? null : Number(groupID) };
}

export function isIndexedKey(value: string): boolean {
  return INDEXED_KEY_RE.test(value);
}
