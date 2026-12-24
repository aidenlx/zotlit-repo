import type { SearchHit } from "./search.ts";
import { PAGE_KIND } from "./search.ts";

export const OTHER_MATCHES_SHOWN = 3;

/**
 * The hits of a row that `matches` gives. `hits` has the order of the search (`SearchPort.find`).
 *
 * - The item record takes no place of the limit, because a view shows it in the title of the paper.
 * - The best page is one of the first {@link OTHER_MATCHES_SHOWN}: it comes after the annotations in `hits`, and a paper can have many. An inside page hit (`SearchHit.inside`) moves there only when the hit in the last of these places is an inside hit too.
 * - The copies (`readAnnotationCopies`) come last, and only with a limit above {@link OTHER_MATCHES_SHOWN}, so that "Show more" still reaches each one.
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
  const last = other[OTHER_MATCHES_SHOWN - 1];
  const page = other.findIndex(
    ({ kind, inside }) => kind === PAGE_KIND && (!inside || last?.inside),
  );
  if (page >= OTHER_MATCHES_SHOWN)
    other.splice(OTHER_MATCHES_SHOWN - 1, 0, ...other.splice(page, 1));
  const listed = limit > OTHER_MATCHES_SHOWN ? [...other, ...copy] : other;
  return [...record, ...listed.slice(0, limit)];
}
