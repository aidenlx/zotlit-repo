import type { Ask } from "#core/search-view/model.ts";
import type { PdfPages } from "#core/search-view/tables.ts";
import type {
  QueryViewRequest,
  QueryViewResult,
} from "#worker/item-query/query-view.ts";
import type { SearchValuesRequest } from "#worker/item-query/search-values.ts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";

import { buildQueryService } from "#__fixtures__/item-query.ts";
import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";
import {
  answerHitsRequests,
  hitsRequest,
  joinHits,
  moreHitsRequest,
  papersRequest,
  readAnswer,
  withMoreHits,
} from "#core/search-view/answer.ts";
import { askOf } from "#core/search-view/model.ts";
import {
  fieldLine,
  kindCounts,
  liveStatus,
} from "#core/search-view/presentation.ts";
import { queryJobRunner } from "#desktop/item-query/job.ts";

const cloudPage = (key: string, pageIndex: number, unlisted = 0) => ({
  library: { type: "user" as const, id: 42 },
  key,
  pageIndex,
  pageLabel: `p${pageIndex}`,
  snippet: "…a chromatic scotoma of",
  ranges: [[3, 12]] as const,
  unlisted,
  anchor: {
    exact: "a chromatic scotoma of",
    prefix: "",
    suffix: "",
    terms: ["chromatic"],
    hint: { kind: "pdf" as const, pageIndex },
  },
});

const GROUP_LIBRARY = { type: "group", id: 4815 } as const;

const KEYS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ".repeat(2);

async function setup() {
  await using stack = new AsyncDisposableStack();
  const database = stack.use(openSearchDatabase());
  const reads = stack.use(
    inProcessReadsService(sharedClientOpener(database.db), {
      handlers: {
        queryJobs: queryJobRunner,
        itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
      },
    }),
  );
  const { handle, service } = await buildQueryService(
    {
      reads: reads.reads,
      source: {
        sourceId: "search-view",
        databasePath: "/zotero/zotero.sqlite",
        dataDir: "/zotero",
        baseAttachmentPath: null,
      },
      effective: () => ({ mode: "all" }),
    },
    stack,
  );
  const owned = stack.move();
  const run = async (request: QueryViewRequest) => {
    const outcome = await handle.run(request, new AbortController().signal);
    if (outcome.kind !== "result")
      throw new Error(`the read failed: ${JSON.stringify(outcome)}`);
    return outcome.result;
  };
  const annotationsOf = async (papers: QueryViewResult) =>
    joinHits(await Promise.all(answerHitsRequests(papers).map(run)));
  const answer = async (
    typed: string,
    kinds: Ask["kinds"] = [],
    pdfPages: PdfPages = "none",
  ) => {
    const ask = askOf({ typed, kinds, sort: "relevance" });
    const papers = await run(papersRequest(ask, { pdfPages }));
    return readAnswer(ask, papers, {
      annotations: await annotationsOf(papers),
      pdfPages,
      withoutFile: new Set(),
    });
  };
  const more = async (request: QueryViewRequest) => {
    const read = await run(request);
    return {
      result: read,
      annotations: await annotationsOf(read),
      withoutFile: new Set<string>(),
    };
  };
  return {
    values: (request: SearchValuesRequest) =>
      Effect.runPromise(service.searchValues(request)),
    run,
    answer,
    more,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe.skipIf(FIXTURE_LIBRARY === null)(
  "the reads of the Search View on the engine",
  () => {
    it("gives each paper its title marks and its annotation and abstract hits, with what an open needs", async () => {
      await using h = await setup();
      const shown = await h.answer("sampling");
      expect(
        shown.papers.map(({ key, title, hits }) => ({ key, title, hits })),
      ).toEqual([
        {
          key: "CHP2YEAR",
          title: { text: "A Chapter on Sampling", ranges: [[13, 21]] },
          hits: [],
        },
        {
          key: "ART2FULL",
          title: { text: "Exact Matching in Literature Review", ranges: [] },
          hits: [
            {
              kind: "annotation",
              key: "ANN2HGHT",
              type: "highlight",
              color: "#ffd400",
              colorName: "yellow",
              text: { text: "an exact match", ranges: [] },
              comment: {
                text: "sampling bias in the review",
                ranges: [[0, 8]],
              },
              pageLabel: null,
              pageIndex: 0,
              attachmentKey: "PDF2LIVE",
            },
          ],
        },
        {
          key: "BK2MNTH2",
          title: { text: "Methods for Everyone", ranges: [] },
          hits: [
            {
              kind: "abstract",
              key: "BK2MNTH2",
              text: {
                text: "Random sampling for everyone, with samples drawn by lot.",
                ranges: [[7, 15]],
              },
            },
          ],
        },
      ]);
    });

    it("reads only the pressed kinds, and counts the matches of each kind that the search read", async () => {
      await using h = await setup();
      expect((await h.answer("sampling")).search?.found).toEqual({
        item: { count: 1, atLeast: false },
        annotation: { count: 1, atLeast: false },
        abstract: { count: 1, atLeast: false },
      });
      const abstracts = await h.answer("sampling", ["abstract"]);
      expect(abstracts.papers.map(({ key }) => key)).toEqual(["BK2MNTH2"]);
      expect(abstracts.search?.found).toEqual({
        abstract: { count: 1, atLeast: false },
      });
    });

    it("lists under its paper each page that ZotLit Cloud gave, and leaves out a PDF that this copy of the library does not have", async () => {
      await using h = await setup();
      const shown = await h.answer("chromatic", [], {
        pages: [
          cloudPage("PDF2GONE", 0),
          { ...cloudPage("PDF2LIVE", 6), quality: "broken-cmap" },
        ],
        state: { _tag: "Ready", updating: false },
        cut: false,
      });
      const { snippet, ranges, anchor } = cloudPage("PDF2LIVE", 6);
      expect(shown.papers.map(({ key, hits }) => ({ key, hits }))).toEqual([
        {
          key: "ART2FULL",
          hits: [
            {
              kind: "page",
              key: "PDF2LIVE#6",
              text: { text: snippet, ranges },
              pageLabel: "p6",
              pageIndex: 6,
              attachmentKey: "PDF2LIVE",
              anchor,
              isGarbled: true,
              isWithoutFile: false,
            },
          ],
        },
      ]);
      expect(shown.search?.found).toMatchObject({
        page: { count: 1, atLeast: false },
      });
    });

    it("offers the item type of a paper that matches only in the pages of ZotLit Cloud", async () => {
      await using h = await setup();
      const reply = await h.values({
        key: "type",
        search: "chromatic",
        searchKinds: ["item", "page"],
        cloudPages: {
          pages: [cloudPage("PDF2LIVE", 6)],
          state: { _tag: "Ready", updating: false },
          cut: false,
        },
        typed: "",
      });
      expect(reply).toMatchObject({
        kind: "result",
        values: { values: [{ value: "journalArticle", papers: 1 }] },
      });
    });

    it("filters the pages of ZotLit Cloud with the conditions of the search, and says when its list is cut", async () => {
      await using h = await setup();
      const pages = {
        pages: [cloudPage("PDF2LIVE", 6)],
        state: { _tag: "Ready", updating: false },
        cut: true,
      } as const;
      const other = await h.answer("type:book chromatic", [], pages);
      expect(other.papers).toEqual([]);
      const [cut] = other.search!.indexes.filter(
        ({ index }) => index === "pages",
      );
      expect(cut).toMatchObject({ cut: true });
      const same = await h.answer("type:journalArticle chromatic", [], pages);
      expect(same.papers.map(({ key }) => key)).toEqual(["ART2FULL"]);
      expect(same.search?.found).toMatchObject({
        page: { count: 1, atLeast: true },
      });
    });

    it("says that matches are missing only when it shows the paper of the PDF with more pages, and only for that paper", async () => {
      await using h = await setup();
      const pages = {
        pages: [
          cloudPage("PDF2LIVE", 6, 1),
          { ...cloudPage("PDF2GRUP", 0), library: GROUP_LIBRARY },
        ],
        state: { _tag: "Ready", updating: false },
        cut: false,
      } as const;
      const read = async (typed: string) => {
        const shown = await h.answer(typed, ["page"], pages);
        const state = { _tag: "Answered", ask: shown.ask, shown } as const;
        return {
          rows: shown.papers.map(({ key, matchCountAtLeast, exhausted }) => ({
            key,
            matchCountAtLeast,
            exhausted,
          })),
          status: liveStatus(state),
          line: fieldLine(state),
          pages: kindCounts(shown, true).find(({ kind }) => kind === "page"),
        };
      };
      const article = {
        rows: [
          { key: "ART2FULL", matchCountAtLeast: true, exhausted: true },
          { key: "ART2FULLg4815", matchCountAtLeast: false, exhausted: true },
        ],
        status: {
          _tag: "Found",
          papers: { count: 2, atLeast: false },
          matches: { count: 2, atLeast: true },
        },
        line: {
          _tag: "Index",
          line: { _tag: "Cut", cuts: [{ cause: "matches" }] },
        },
        pages: { kind: "page", count: 2, atLeast: true },
      };
      expect({
        words: await read("chromatic"),
        article: await read("type:journalArticle chromatic"),
        book: await read("type:book chromatic"),
      }).toEqual({
        words: article,
        article,
        book: {
          rows: [],
          status: { _tag: "Nothing" },
          line: null,
          pages: { kind: "page", count: 0, atLeast: false },
        },
      });
    });

    it("lists the next annotation hits of a paper on Show more, then stops", async () => {
      await using h = await setup();
      const shown = await h.answer("comment");
      const paper = shown.papers.find(({ key }) => key === "ART2FULL")!;
      expect(paper).toMatchObject({
        matchCount: 5,
        listed: 3,
        exhausted: false,
      });
      const asked = moreHitsRequest(shown, paper);
      const next = withMoreHits(shown, {
        paper: paper.key,
        asked,
        ...(await h.more(asked)),
      });
      const more = next.papers.find(({ key }) => key === "ART2FULL")!;
      expect(more.hits).toHaveLength(5);
      expect(new Set(more.hits.map(({ key }) => key)).size).toBe(5);
      expect(more).toMatchObject({ listed: 5, exhausted: true });
    });

    it("reads the annotation hits of an answer with many open pages", async () => {
      await using h = await setup();
      const absent = Array.from(
        { length: 2_000 },
        (_, at) => `ABSENT${KEYS[Math.floor(at / 32)]}${KEYS[at % 32]}g1234567`,
      );
      const read = await h.run(hitsRequest([...absent, "ANN2HGHT"]));
      expect(read.rows?.map(({ indexedKey }) => indexedKey)).toEqual([
        "ANN2HGHT",
      ]);
    });

    it("lists under a paper the first annotations that meet the conditions of a search with no word, and the next ones on Show more", async () => {
      await using h = await setup();
      const shown = await h.answer("color:yellow tag:method");
      const paper = shown.papers.find(({ key }) => key === "ART2FULL")!;
      expect(paper).toMatchObject({
        matchCount: 7,
        listed: 3,
        exhausted: false,
      });
      const asked = moreHitsRequest(shown, paper);
      const next = withMoreHits(shown, {
        paper: paper.key,
        asked,
        ...(await h.more(asked)),
      });
      const more = next.papers.find(({ key }) => key === "ART2FULL")!;
      expect(more.hits.map(({ key }) => key)).toEqual([
        "ANN2LINK",
        "ANN2BAD2",
        "ANN2NOTE",
        "ANN2IMAG",
        "ANN2INK2",
        "ANN2UNDR",
        "ANN2TEXT",
      ]);
      expect(more.exhausted).toBe(true);
    });

    it("reads a search of conditions only with no match fields, which the engine refuses there", async () => {
      await using h = await setup();
      const shown = await h.answer("type:book");
      expect(shown.papers.length).toBeGreaterThan(0);
      expect(shown.papers.every(({ hits }) => hits.length === 0)).toBe(true);
    });
  },
);
