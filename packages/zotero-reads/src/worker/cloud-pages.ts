import { Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import {
  getItemIDsByKey,
  getPapersOfHits,
  resolveIndexedKeyLibraries,
} from "@zotlit/db";
import type {
  FoundUnits,
  SearchHit,
  SearchPort,
  SearchRequest,
} from "@zotlit/item-query";
import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { read } from "./connection.ts";
import { NO_PAGE_MARKS } from "./pdf-texts.ts";
import { indexFailed } from "./unit-search.ts";

export function cloudPagePort(
  client: ZoteroDatabase,
  { pages, state, cut }: CloudPages,
): Pick<SearchPort, "find" | "marks"> {
  const hitsOf = (
    db: ZoteroDatabase,
    { libraryIDs, hit }: SearchRequest,
  ): SearchHit[] => {
    const places = resolveIndexedKeyLibraries(
      db,
      pages.map(({ library: { type, id }, key }) =>
        formatIndexedKey(key, type === "group" ? id : null),
      ),
    );
    const attachments = Map.groupBy(
      places.filter((place) => place !== null),
      ({ libraryID }) => libraryID,
    )
      .entries()
      .flatMap(([libraryID, inLibrary]) =>
        getItemIDsByKey(db, libraryID, [
          ...new Set(inLibrary.map(({ key }) => key)),
        ]).map(({ itemID, key }) => ({ itemID, key, libraryID })),
      )
      .toArray();
    const papers = getPapersOfHits(db, { attachments, libraryIDs, hit });
    return pages.flatMap(({ key, pageIndex, unlisted }, at): SearchHit[] => {
      const attachment = attachments.find(
        (held) => held.key === key && held.libraryID === places[at]?.libraryID,
      );
      const parentItemID = attachment && papers.get(attachment.itemID);
      return attachment === undefined || parentItemID === undefined
        ? []
        : [
            {
              kind: "page",
              ...attachment,
              attachmentID: attachment.itemID,
              parentItemID,
              pageIndex,
              ...(unlisted > 0 && { cutInFile: true }),
            },
          ];
    });
  };
  return {
    find: Effect.fn("CloudPages.find")((request) =>
      read(client, (db): FoundUnits => ({
        hits: hitsOf(db, request),
        indexes: [{ index: "pages", state, cut }],
        next: null,
      })).pipe(Effect.catch(indexFailed(request.kinds))),
    ),
    marks: Effect.fn("CloudPages.marks")(({ units }) =>
      Effect.succeed(
        units.map((unit) => {
          const page = pages.find(
            ({ key, pageIndex }) =>
              key === unit.key && pageIndex === unit.pageIndex,
          );
          if (page === undefined) return NO_PAGE_MARKS;
          const { pageLabel, snippet, ranges, anchor, quality } = page;
          return {
            pageLabel,
            fields: [],
            excerpt: { snippet, ranges, anchor, ...(quality && { quality }) },
          };
        }),
      ),
    ),
  };
}
