import { DateTime } from "effect";

import { parseIndexedKey } from "@zotlit/zotero-types/keys";

/** Zotero keeps the last read of a file of a group in a setting of My Library. */
export type LastReadPlace =
  | { readonly kind: "item"; readonly key: string }
  | { readonly kind: "setting"; readonly name: string };

export function lastReadPlaceOf(attachmentKey: string): LastReadPlace | null {
  const parsed = parseIndexedKey(attachmentKey);
  if (!parsed) return null;
  const { key, groupID } = parsed;
  return groupID === null
    ? { kind: "item", key }
    : { kind: "setting", name: `lastRead_g${groupID}_${key}` };
}

export const lastReadOf = (instant: DateTime.Utc): number =>
  Math.round(DateTime.toEpochMillis(instant) / 1000);
