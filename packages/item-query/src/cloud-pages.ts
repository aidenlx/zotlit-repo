import type { PageExcerpt, SearchIndexState } from "./search.ts";

export interface PageInCloud extends PageExcerpt {
  /** The Library as zotero.org names it. */
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly key: string;
  readonly pageIndex: number;
  readonly pageLabel: string | null;
}

export const CLOUD_PAGES_OF_PDF = 3;

/** The most pages that one search of ZotLit Cloud gives. */
export const CLOUD_PAGES_OF_SEARCH = 50;

export interface CloudPages {
  /** Best first. */
  readonly pages: readonly PageInCloud[];
  readonly state: Exclude<SearchIndexState, { readonly _tag: "Unavailable" }>;
  /** ZotLit Cloud can have more matches than these pages. */
  readonly cut: boolean;
}
