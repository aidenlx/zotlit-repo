import type { Ask } from "#core/search-view/model.ts";
import type { QueryViewRequest } from "#worker/item-query/query-view.ts";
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
  answerHitsRequest,
  hitsRequest,
  moreHitsRequest,
  papersRequest,
  readAnswer,
  withMoreHits,
} from "#core/search-view/answer.ts";
import { askOf } from "#core/search-view/model.ts";
import { queryJobRunner } from "#desktop/item-query/job.ts";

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
  const { handle } = await buildQueryService(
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
  const answer = async (typed: string, kinds: Ask["kinds"] = []) => {
    const ask = askOf({ typed, kinds, sort: "relevance" });
    const papers = await run(papersRequest(ask));
    const asked = answerHitsRequest(papers);
    return readAnswer(ask, papers, asked && (await run(asked)));
  };
  const more = async (request: QueryViewRequest) => {
    const read = await run(request);
    const asked = answerHitsRequest(read);
    return { result: read, annotations: asked && (await run(asked)) };
  };
  return {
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
