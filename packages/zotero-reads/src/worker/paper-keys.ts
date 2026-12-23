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
  readonly prefix: number;
}

/** The papers whose citation key starts with the text, the shortest key first. */
export function papersWithCitationKey(
  db: ZoteroDatabase,
  typed: string,
  scope: SearchScope,
): Map<number, CitedRow> {
  const pasted = typed.trim().replace(LEADING_AT, "").normalize("NFC");
  const cited = new Map<number, CitedRow>();
  for (const prefix of new Set([pasted, cleanQuery(typed).normalize("NFC")]))
    if (prefix.length > 0 && !WHITESPACE.test(prefix))
      for (const row of searchByCitationKeyPrefix(db, prefix, scope))
        if ((cited.get(row.itemID)?.prefix ?? 0) < prefix.length)
          cited.set(row.itemID, { row, prefix: prefix.length });
  return cited;
}
