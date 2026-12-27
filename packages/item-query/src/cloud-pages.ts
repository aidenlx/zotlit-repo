import type { PageExcerpt, SearchIndexState } from "./search.ts";

export interface PageInCloud extends PageExcerpt {
  /** The Library as zotero.org names it. */
  readonly library: { readonly type: "user" | "group"; readonly id: number };
  readonly key: string;
  readonly pageIndex: number;
  readonly pageLabel: string | null;
  /** The matching pages of this PDF that ZotLit Cloud leaves out. Each counts on one page only. */
  readonly unlisted: number;
}

export const CLOUD_PAGES_OF_PDF = 3;

/** The most pages that one search of ZotLit Cloud gives. */
export const CLOUD_PAGES_OF_SEARCH = 50;

export interface CloudPages {
  /** Best first. */
  readonly pages: readonly PageInCloud[];
  readonly state: Exclude<SearchIndexState, { readonly _tag: "Unavailable" }>;
  /** ZotLit Cloud can have matches that are in neither `pages` nor their `unlisted`. */
  readonly cut: boolean;
}
