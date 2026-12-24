import type { IndexLine } from "#core/search-view/presentation.ts";

import {
  ONLINE_STATUS_ROW,
  SEARCH_COMPONENT_ROW,
  SEARCH_INDEX_ROW,
} from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";

type Unavailable = Extract<IndexLine, { _tag: "Unavailable" }>;

const ROWS: {
  readonly [Reason in Unavailable["reason"]]: string | null;
} = {
  "search-tokenizer": SEARCH_COMPONENT_ROW,
  "sqlite-engine": ONLINE_STATUS_ROW,
  index: SEARCH_INDEX_ROW,
  "pdf-text": null,
};

/** The settings row that says why an index is unavailable and how to fix it. */
export const indexLineRow = (line: IndexLine): string | null =>
  line._tag === "Unavailable" ? ROWS[line.reason] : null;
