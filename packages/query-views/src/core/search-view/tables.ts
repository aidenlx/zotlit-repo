import type { SearchKind, SortSpec } from "@zotlit/item-query";
import { PAGE_KIND } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

export const HIT_KINDS = [
  {
    kind: "annotation",
    chip: () => m.search_view_kind_annotations(),
    name: () => m.search_view_hit_annotation(),
  },
  {
    kind: "abstract",
    chip: () => m.search_view_kind_abstracts(),
    name: () => m.search_view_hit_abstract(),
  },
  {
    kind: "page",
    chip: () => m.search_view_kind_pages(),
    name: () => m.search_view_hit_page(),
  },
] as const satisfies readonly {
  readonly kind: Exclude<SearchKind, "item">;
  readonly chip: () => string;
  readonly name: () => string;
}[];

export type HitKind = (typeof HIT_KINDS)[number]["kind"];

/** The kinds that a search of the view reads: the kinds that it shows. A note is not yet a hit of the view, so a search reads no note. With `pages` false, the library keeps no text of its PDFs. */
export function readKinds(
  asked: readonly HitKind[],
  pages: boolean,
): readonly SearchKind[] {
  const readable = (kind: HitKind) => pages || kind !== "page";
  const chosen = asked.filter(readable);
  return chosen.length > 0
    ? chosen
    : ["item", ...HIT_KINDS.map(({ kind }) => kind).filter(readable)];
}

export const hitKind = (kind: HitKind) =>
  HIT_KINDS.find((entry) => entry.kind === kind)!;

export const SEARCH_SORTS = [
  {
    sort: "relevance",
    label: () => m.search_view_sort_relevance(),
    spec: [],
  },
  {
    sort: "added",
    label: () => m.search_view_sort_added(),
    spec: [{ field: "dateAdded", direction: "desc" }],
  },
  {
    sort: "year",
    label: () => m.search_view_sort_year(),
    spec: [{ field: "date", direction: "desc" }],
  },
  {
    sort: "title",
    label: () => m.search_view_sort_title(),
    spec: [{ field: "title", direction: "asc" }],
  },
] as const satisfies readonly {
  readonly sort: string;
  readonly label: () => string;
  readonly spec: readonly SortSpec[];
}[];

export type SearchSort = (typeof SEARCH_SORTS)[number]["sort"];

export const searchSort = (sort: SearchSort) =>
  SEARCH_SORTS.find((entry) => entry.sort === sort)!;

/**
 * The PDF pages take the longest read, so the other kinds do not wait for them.
 * The order of relevance puts a paper with only a page hit after the others, so
 * no paper that is shown moves. Each other sort can put it between them.
 */
export const pagesJoinLater = ({
  kinds,
  sort,
}: {
  readonly kinds: readonly HitKind[];
  readonly sort: SearchSort;
}): boolean =>
  sort === "relevance" &&
  (kinds.length === 0 || (kinds.length > 1 && kinds.includes(PAGE_KIND)));
