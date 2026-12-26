import type { SearchKind, SortSpec } from "@zotlit/item-query";
import { PAGE_KIND } from "@zotlit/item-query";
import type { CloudPages } from "@zotlit/item-query";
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

/** The PDF pages that a read can find: none, those of the PDF texts on this device, or those that ZotLit Cloud gave. */
export type PdfPages = "none" | "stored" | CloudPages;

/** A note is not yet a hit of the view, so no search reads it. */
export function readKinds(
  asked: readonly HitKind[],
  readsPdfs: boolean,
): readonly SearchKind[] {
  const readable = (kind: HitKind) => readsPdfs || kind !== PAGE_KIND;
  const chosen = asked.filter(readable);
  return chosen.length > 0
    ? chosen
    : ["item", ...HIT_KINDS.map(({ kind }) => kind).filter(readable)];
}

export const asksPages = (kinds: readonly HitKind[]) =>
  readKinds(kinds, true).includes(PAGE_KIND);

export const asksOnlyPages = (kinds: readonly HitKind[]) =>
  readKinds(kinds, true).every((kind) => kind === PAGE_KIND);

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
