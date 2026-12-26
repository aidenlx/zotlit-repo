import type { QueryRow, RowSearch } from "@zotlit/item-query";

import { passageLink } from "#worker/pdf-read/contract.ts";

export const withPagePlace = ({
  pageIndex,
  anchor,
  ...match
}: RowSearch["matches"][number]) =>
  pageIndex === undefined || !anchor
    ? match
    : { ...match, pdfPage: pageIndex + 1, link: passageLink(anchor) };

export function withPagePlaces(row: QueryRow): QueryRow {
  const { matches } = row.values as { matches?: RowSearch["matches"] };
  if (matches === undefined) return row;
  return {
    ...row,
    values: {
      ...row.values,
      matches: matches.map(withPagePlace),
    },
  };
}
