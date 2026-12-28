import { regex } from "@zotlit/config/regex";
import { normalizeText } from "@zotlit/zotero-compat";

import type { Target } from "./model.ts";

// The server of zotero.org removes these characters from each text that it stores.
const REMOVED_BY_ZOTERO = regex("[\\u0000-\\u0008\\u000b-\\u001f\\u007f]", "g");

/** The most characters that zotero.org stores. It refuses or cuts a longer one. A Zotero on a computer has no limit. */
export const LONGEST = { text: 7500, tag: 255 } as const;
export type LimitedField = keyof typeof LONGEST;

export const isZoteroOrg = (target: Target) => typeof target === "number";

export function storedForm(
  target: Target,
  kind: "text" | "tag",
  text: string,
): string | null {
  if (!isZoteroOrg(target)) return normalizeText(text) || null;
  const clean = text.replaceAll(REMOVED_BY_ZOTERO, "");
  return (kind === "tag" ? clean.trim() : clean) || null;
}

/** Zotero counts a character outside the Basic Multilingual Plane as one. */
export const isTooLong = (field: LimitedField, text: string): boolean =>
  text.length > LONGEST[field] && Array.from(text).length > LONGEST[field];
