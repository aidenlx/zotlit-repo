import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import type { FoundUnits, SearchHit, SearchKind } from "@zotlit/item-query";
import { NO_PDF_TEXT, noCitations } from "@zotlit/item-query";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { ItemSearch } from "./item-search.ts";
import { searchWithPages } from "./pdf-texts.ts";

import { findRequest } from "#__fixtures__/find-jobs.ts";

const READY = { _tag: "Ready", updating: false } as const;

const hit = (kind: SearchKind, inside = false): SearchHit => ({
  kind,
  key: kind,
  libraryID: 1,
  itemID: 1,
  attachmentID: null,
  parentItemID: 1,
  ...(inside && { inside: true }),
});

const found = (
  index: FoundUnits["indexes"][number]["index"],
  hits: readonly SearchHit[],
  next: FoundUnits["next"] = null,
): FoundUnits => ({
  hits,
  indexes: [{ index, state: READY, cut: false }],
  next,
});

const pages = found("pages", [hit("page"), hit("page", true)]);

const searchOf = (own: FoundUnits) =>
  searchWithPages(
    stubService<ItemSearch["Service"]>("ItemSearch", {
      find: () => Effect.succeed(own),
      namedPapers: () => Effect.succeed(null),
      newestPapers: () => Effect.succeed(null),
    }),
    {
      find: () => Effect.succeed(pages),
      marks: () => Effect.succeed([]),
      citations: () => Effect.succeed(noCitations(NO_PDF_TEXT)),
    },
  ).find(findRequest("etwork", { kinds: ["item", "annotation", "page"] }));

it.effect(
  "puts the pages before the inside hits of the other kinds, and the inside hits of the pages last",
  () =>
    Effect.gen(function* () {
      const { hits, indexes } = yield* searchOf(
        found("units", [hit("item"), hit("annotation", true)]),
      );
      expect(hits).toEqual([
        hit("item"),
        hit("page"),
        hit("annotation", true),
        hit("page", true),
      ]);
      expect(indexes.map(({ cut }) => cut)).toEqual([false, false]);
    }),
);

it.effect(
  "leaves out the inside hits of the pages while another index has a next window, and says cut",
  () =>
    Effect.gen(function* () {
      const { hits, indexes } = yield* searchOf(
        found("units", [hit("item")], { items: 5 }),
      );
      expect(hits).toEqual([hit("item"), hit("page")]);
      expect(indexes).toMatchObject([
        { index: "units", cut: false },
        { index: "pages", cut: true },
      ]);
    }),
);
