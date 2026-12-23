import type { SearchHit } from "./search.ts";
import { PAGE_KIND } from "./search.ts";

export const MATCHES_SHOWN = 3;

/**
 * The hits of a row that `matches` gives, in their order, from its hits with the best first:
 *
 * 1. The hit of the item record, which takes no place of the limit: a view shows it in the title of the paper.
 * 2. The other hits, `limit` of them. The best page is one of the first {@link MATCHES_SHOWN}, because the annotations come before the pages and a paper can have many.
 * 3. The copies: the annotations with the type, the text, the comment and the position of an earlier hit. The first list leaves them out, and a longer list has them last, so each stays in reach.
 */
export function shownHits(
  hits: readonly SearchHit[],
  copies: ReadonlySet<number>,
  limit: number,
): SearchHit[] {
  const {
    record = [],
    other = [],
    copy = [],
  } = Object.groupBy(hits, ({ kind, itemID }) => {
    if (kind === "item") return "record";
    return kind === "annotation" && copies.has(itemID) ? "copy" : "other";
  });
  const page = other.findIndex(({ kind }) => kind === PAGE_KIND);
  if (page >= MATCHES_SHOWN)
    other.splice(MATCHES_SHOWN - 1, 0, ...other.splice(page, 1));
  const listed = limit > MATCHES_SHOWN ? [...other, ...copy] : other;
  return [...record, ...listed.slice(0, limit)];
}
