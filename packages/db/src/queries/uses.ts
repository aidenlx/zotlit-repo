import type { ZoteroDatabase } from "#client/database.ts";

import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { UsePapersRow } from "./sql/usePapers.sql";
import { usePapers } from "./sql/usePapers.sql";

export type Uses = Readonly<Record<string, number>>;

export const usePapersOf = (uses: Uses) =>
  usePapers({
    uses: JSON.stringify(
      Object.keys(uses).flatMap((indexedKey) => {
        const parsed = parseIndexedKey(indexedKey);
        return parsed ? [[parsed.key, parsed.groupID]] : [];
      }),
    ),
  });

export function usesByPaper(uses: Uses, rows: readonly UsePapersRow[]): Uses {
  const papers = new Map(
    rows.map(({ key, groupID, paperKey }) => [
      formatIndexedKey(key, groupID),
      formatIndexedKey(paperKey, groupID),
    ]),
  );
  const byPaper: Record<string, number> = {};
  for (const [indexedKey, use] of Object.entries(uses)) {
    const paper = papers.get(indexedKey) ?? indexedKey;
    byPaper[paper] = Math.max(byPaper[paper] ?? use, use);
  }
  return byPaper;
}

export const getUsesByPaper = (db: ZoteroDatabase, uses: Uses): Uses =>
  usesByPaper(uses, db.all(usePapersOf(uses)));
