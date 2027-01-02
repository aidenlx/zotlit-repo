import { Effect, Layer, SubscriptionRef } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type { App } from "obsidian";
import { Scope } from "obsidian";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type { LibraryScopeState } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import {
  citing,
  counts,
  heldCitingPapers,
} from "@zotlit/query-views/__fixtures__/citing-papers.ts";
import { openScenarioQueries } from "@zotlit/query-views/__fixtures__/scenario-queries.ts";
import {
  citedCount,
  listOf,
} from "@zotlit/query-views/core/citing-papers/citing.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import {
  DEFAULT_LIBRARY_SCOPE,
  MY_LIBRARY_SCOPE,
} from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { ReadingCardDeps, ReadingCardHost } from "./reading-card.tsx";
import { ReadingCard } from "./reading-card.tsx";

import { makeLibraryHost } from "#__fixtures__/library.ts";

beforeAll(() => setMockPlatform({ isMacOS: true }));
afterAll(resetMockPlatform);

async function openCard(
  queries: Layer.Layer<QueryService> = Layer.mock(QueryService, {
    run: () => Effect.never,
  }),
) {
  await using stack = new AsyncDisposableStack();
  const { counting, listing, layer } = heldCitingPapers();
  const scope = Effect.runSync(
    SubscriptionRef.make<LibraryScopeState>({
      current: null,
      all: null,
      invalid: false,
      effective: DEFAULT_LIBRARY_SCOPE,
      libraryRows: null,
    }),
  );
  const host = stack.use(
    await makeLibraryHost({
      services: Layer.mergeAll(
        layer,
        Layer.mock(LibraryScope, {
          effective: Effect.map(
            SubscriptionRef.get(scope),
            ({ effective }) => effective,
          ),
          changes: SubscriptionRef.changes(scope),
        }),
        queries,
      ),
    }),
  );
  const { registry } = host;
  const runner = stack.use(makeViewRunner(registry));
  const pdfTexts = Atom.make<PdfTextState | null>(null);
  const card = new ReadingCard(
    stubService<ReadingCardDeps>("ReadingCardDeps", {
      app: stubService<App>("App", { scope: new Scope() }),
      registry,
      run: runner.run,
      pdfTexts,
      opener: stubService<ReadingCardDeps["opener"]>("Opener", {}),
      literatureNotes: stubService<ReadingCardDeps["literatureNotes"]>(
        "LiteratureNotes",
        { on: () => () => {} },
      ),
    }),
    stubService<ReadingCardHost>("ReadingCardHost", {
      row: () => null,
      onEscape: () => {},
    }),
  );
  card.load();
  stack.defer(() => card.unload());
  const state = () => registry.get(card.citing.state);
  const lifetime = stack.move();
  return {
    card,
    counting,
    listing,
    readPdfs: () =>
      registry.set(pdfTexts, { _tag: "Off", searchable: 1, unindexed: 0 }),
    searchOnlyMyLibrary: () =>
      Effect.runSync(
        SubscriptionRef.update(scope, (state) => ({
          ...state,
          effective: MY_LIBRARY_SCOPE,
        })),
      ),
    scopes: () => counting.reads.map(({ request }) => request.scope),
    asked: () => counting.reads.map(({ request }) => request.papers),
    count: (paper: string) => citedCount(state(), paper),
    list: (paper: string) => listOf(state(), paper),
    [Symbol.asyncDispose]: () => lifetime.disposeAsync(),
  };
}

it("lists the annotations of a PDF with no paper in its quotes and its list", async () => {
  using scenario = openScenarioQueries();
  // The card finds the library by the key, and PDF2SOLO is no Zotero key.
  scenario.sqlite.exec(
    "update items set key = 'PDF2STAN' where key = 'PDF2SOLO'",
  );
  await using h = await openCard(scenario.layer);
  h.card.show("PDF2STAN");
  h.card.showDisclosures({ allFields: false, annotations: true });
  await vi.waitFor(() => {
    expect(h.card.state.item?.quotes.map(({ key }) => key)).toEqual([
      "ANN2SOLO",
    ]);
    expect(
      h.card.query.state
        .getState()
        .results?.records.map(({ row }) => row.indexedKey),
    ).toEqual(["ANN2SOLO"]);
  });
});

describe("the citing papers of the Reading Card", () => {
  it("closes the list at the next selection, and drops the late answers for the paper before it", async () => {
    await using h = await openCard();
    h.card.show("BOOK2222");
    (await h.counting.nth(0)).answer(counts({ BOOK2222: 1 }));
    await vi.waitFor(() => expect(h.count("BOOK2222")).toBe(1));
    h.card.citing.toggle("BOOK2222");
    const late = await h.listing.nth(0);

    h.card.show("PAPER333");
    expect(h.list("BOOK2222")).toBeNull();
    late.answer([citing("A")]);
    (await h.counting.nth(1)).answer(counts({ PAPER333: 2 }));
    await vi.waitFor(() => expect(h.count("PAPER333")).toBe(2));

    h.card.show("BOOK2222");
    (await h.counting.nth(2)).answer(counts({ BOOK2222: 1 }));
    await vi.waitFor(() => expect(h.count("BOOK2222")).toBe(1));
    expect(h.list("BOOK2222")).toBeNull();
    h.card.show(null);
    expect(h.count("BOOK2222")).toBe(0);
    expect(h.asked()).toEqual([["BOOK2222"], ["PAPER333"], ["BOOK2222"]]);
  });

  it("counts again when the person changes the libraries to search", async () => {
    await using h = await openCard();
    h.card.show("BOOK2222");
    (await h.counting.nth(0)).answer(counts({ BOOK2222: 2 }));
    await vi.waitFor(() => expect(h.count("BOOK2222")).toBe(2));

    h.searchOnlyMyLibrary();
    (await h.counting.nth(1)).answer(counts({ BOOK2222: 1 }));
    await vi.waitFor(() => expect(h.count("BOOK2222")).toBe(1));
    expect(h.scopes()).toEqual([DEFAULT_LIBRARY_SCOPE, MY_LIBRARY_SCOPE]);
  });

  it("counts again when the text of a PDF comes, and keeps the open list", async () => {
    await using h = await openCard();
    h.card.show("BOOK2222");
    (await h.counting.nth(0)).answer(counts({ BOOK2222: 1 }));
    await vi.waitFor(() => expect(h.count("BOOK2222")).toBe(1));
    h.card.citing.toggle("BOOK2222");
    (await h.listing.nth(0)).answer([citing("A")]);
    await vi.waitFor(() => expect(h.list("BOOK2222")?._tag).toBe("Read"));

    h.readPdfs();
    (await h.counting.nth(1)).answer(counts({ BOOK2222: 2 }));
    (await h.listing.nth(1)).answer([citing("A"), citing("B")]);
    await vi.waitFor(() => expect(h.count("BOOK2222")).toBe(2));
    expect(h.list("BOOK2222")).toEqual({
      _tag: "Read",
      papers: [citing("A"), citing("B")],
    });
  });
});
