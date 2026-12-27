import { Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { getAccountUserID, getLibraries } from "@zotlit/db";
import { PAGE_KIND, readSearch } from "@zotlit/item-query";
import type { SearchHit } from "@zotlit/item-query";
import { CLOUD_PAGES_OF_PDF } from "@zotlit/item-query/cloud-pages";
import { rowMatch } from "@zotlit/item-query/search-matches";
import { withPagePlace } from "@zotlit/query-views/worker/item-query/page-places.ts";
import type { OpenPdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts-core.ts";

import type { PdfPageAnswer, PdfPageHit, PdfPageSearch } from "./interface.ts";
import { PDF_TEXT_RULES } from "./interface.ts";
import { readPdfTexts } from "./pdf-text-reads.ts";

const HITS = 20;

function libraryRefs(library: ZoteroDatabase) {
  const userID = getAccountUserID(library);
  return new Map(
    getLibraries(library).flatMap(({ libraryID, type, groupID }) => {
      const id = type === "group" ? groupID : userID;
      return id === null ? [] : [[libraryID, { type, id }] as const];
    }),
  );
}

export const searchPages = Effect.fnUntraced(function* (
  { library, texts }: { library: ZoteroDatabase; texts: OpenPdfTexts },
  { search, limit = HITS }: PdfPageSearch,
): Effect.fn.Return<PdfPageAnswer> {
  const read = readSearch(search);
  if ("problem" in read || read.tokens.length > 0)
    return { state: "invalid-request", reason: PDF_TEXT_RULES.search };
  const { terms } = read;
  const pages = readPdfTexts(library, texts);
  const refs = libraryRefs(library);
  const { hits, indexes } = yield* pages.find({
    terms,
    kinds: [PAGE_KIND],
    libraryIDs: [...refs.keys()],
    hit: null,
    otherMatchesShown: CLOUD_PAGES_OF_PDF,
    most: limit,
  });
  const units = hits.slice(0, limit);
  const marks = yield* pages.marks({ terms, units });
  const { index: _index, ...index } = indexes[0]!;
  return {
    state: "searched",
    hits: units.map((hit: SearchHit, at): PdfPageHit => {
      const {
        kind: _kind,
        field: _field,
        ...place
      } = withPagePlace(rowMatch(hit, marks[at]!, terms));
      return {
        library: refs.get(hit.libraryID)!,
        ...place,
        ...(hit.unlisted !== undefined && { unlisted: hit.unlisted }),
      };
    }),
    index: { ...index, cut: index.cut || hits.length > units.length },
  };
});
