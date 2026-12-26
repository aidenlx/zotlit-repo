import type { PageExcerpt, SearchIndexState } from "./search.ts";

export interface PageInCloud extends PageExcerpt {
  /** The Library as zotero.org names it. */
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly key: string;
  readonly pageIndex: number;
  readonly pageLabel: string | null;
}

/** The pages that ZotLit Cloud found for the words of a search, best first. */
export interface CloudPages {
  readonly pages: readonly PageInCloud[];
  readonly state: Exclude<SearchIndexState, { readonly _tag: "Unavailable" }>;
  /** ZotLit Cloud can have more matches than these pages. */
  readonly cut: boolean;
}
