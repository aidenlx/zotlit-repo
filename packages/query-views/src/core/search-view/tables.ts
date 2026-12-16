import type {
  SearchIndexCoverage,
  SearchKind,
  SortSpec,
} from "@zotlit/item-query";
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
] as const satisfies readonly {
  readonly kind: Exclude<SearchKind, "item">;
  readonly chip: () => string;
  readonly name: () => string;
}[];

export type HitKind = (typeof HIT_KINDS)[number]["kind"];

export const INDEX_OF_KIND: Readonly<
  Record<SearchKind, SearchIndexCoverage["index"]>
> = {
  item: "items",
  annotation: "units",
  abstract: "units",
};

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
