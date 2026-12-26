import { Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { getAccountUserID, getLibraries } from "@zotlit/db";
import { CLOUD_SOURCE } from "@zotlit/db/pdf-text";
import { PAGE_KIND, readSearch } from "@zotlit/item-query";
import type { SearchHit } from "@zotlit/item-query";
import { rowMatch } from "@zotlit/item-query/search-matches";
import { withPagePlace } from "@zotlit/query-views/worker/item-query/page-places.ts";
import type { OpenPdfTexts } from "@zotlit/zotero-reads/worker/pdf-texts-core.ts";
import { makePdfTextsCore } from "@zotlit/zotero-reads/worker/pdf-texts-core.ts";

import type { PdfPageAnswer, PdfPageHit, PdfPageSearch } from "./interface.ts";
import { PDF_TEXT_RULES } from "./interface.ts";
import { inflatePart } from "./pdf-text-file.ts";

const PAGES_OF_FILE = 3;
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
  const pages = makePdfTextsCore({
    borrow: Effect.succeed(library),
    store: Effect.succeed(texts),
    sourceIDOf: () => Effect.succeed(CLOUD_SOURCE),
    inflate: inflatePart,
    reading: () => "none",
  });
  const refs = libraryRefs(library);
  const { hits, indexes } = yield* pages.find({
    terms,
    kinds: [PAGE_KIND],
    libraryIDs: [...refs.keys()],
    hit: null,
    otherMatchesShown: PAGES_OF_FILE,
  });
  const units = hits.slice(0, limit);
  const marks = yield* pages.marks({ terms, units });
  const { index: _index, pdfsReadBefore: _read, ...index } = indexes[0]!;
  return {
    state: "searched",
    hits: units.map((hit: SearchHit, at): PdfPageHit => {
      const {
        kind: _kind,
        field: _field,
        ...place
      } = withPagePlace(rowMatch(hit, marks[at]!));
      return { library: refs.get(hit.libraryID)!, ...place };
    }),
    index,
  };
});
