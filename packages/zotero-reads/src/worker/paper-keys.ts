import { regex } from "@zotlit/config/regex";
import type { ZoteroDatabase } from "@zotlit/db";
import { searchByCitationKeyPrefix } from "@zotlit/db/search";
import type { SearchRow, SearchScope } from "@zotlit/db/search";

import { cleanQuery } from "./query.ts";

const LEADING_AT = regex("^@", "u");
const WHITESPACE = regex("\\s", "u");

export interface CitedRow {
  readonly row: SearchRow;
  /** The length of the start of the citation key that the text gives. */
  readonly prefixLength: number;
  /** The text is the whole citation key. */
  readonly whole: boolean;
}

/** In the order of the hits: first the keys that start with the text as typed, then those that start with its cleaned form, each with the shortest key first. */
export function papersWithCitationKey(
  db: ZoteroDatabase,
  typed: string,
  scope: SearchScope,
): Map<number, CitedRow> {
  const pasted = typed.trim().replace(LEADING_AT, "").normalize("NFC");
  const cited = new Map<number, CitedRow>();
  for (const prefix of new Set([pasted, cleanQuery(typed).normalize("NFC")]))
    if (prefix.length > 0 && !WHITESPACE.test(prefix))
      for (const { whole, ...row } of searchByCitationKeyPrefix(
        db,
        prefix,
        scope,
      ))
        if ((cited.get(row.itemID)?.prefixLength ?? 0) < prefix.length)
          cited.set(row.itemID, {
            row,
            prefixLength: prefix.length,
            whole: whole === 1,
          });
  return cited;
}
