import type { SearchViewState } from "#core/search-view/model.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";

import type { PageSource } from "./runner.ts";
import { makeSearchRunner } from "./runner.ts";

import { openScenarioQueries } from "#__fixtures__/scenario-queries.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { askOf, shownOf } from "#core/search-view/model.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

interface Read {
  readonly request: QueryViewRequest;
  readonly answer: (outcome: QueryViewOutcome) => void;
  interrupted: boolean;
}

function heldQueries() {
  const reads: Read[] = [];
  const run = (request: QueryViewRequest) =>
    Effect.callback<QueryViewOutcome>((resume) => {
      const read: Read = {
        request,
        answer: (outcome) => resume(Effect.succeed(outcome)),
        interrupted: false,
      };
      reads.push(read);
      return Effect.sync(() => {
        read.interrupted = true;
      });
    });
  const nth = (at: number) =>
    vi.waitFor(() => {
      const read = reads[at];
      if (!read) throw new Error(`read ${at} has not started`);
      return read;
    });
  return { reads, run, nth };
}

async function setup({
  pageSource = "none",
  withoutFile = [],
  queries: layerQueries,
}: {
  readonly queries?: Layer.Layer<QueryService>;
  readonly pageSource?: PageSource;
  readonly withoutFile?: readonly string[];
} = {}) {
  const fileAsks: (readonly string[])[] = [];
  const queries = heldQueries();
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        layerQueries ?? Layer.mock(QueryService, { run: queries.run }),
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  const tasks = makeViewRunner(registry);
  const runner = makeSearchRunner(registry, tasks, {
    pageSource: () => pageSource,
    files: {
      withoutFile: (keys) =>
        Effect.sync(() => {
          fileAsks.push(keys);
          return new Set(withoutFile.filter((key) => keys.includes(key)));
        }),
    },
  });
  const states: SearchViewState[] = [];
  const unsubscribe = registry.subscribe(runner.state, (state) =>
    states.push(state),
  );
  return {
    queries,
    fileAsks,
    runner,
    tasks,
    states,
    state: () => registry.get(runner.state),
    extending: () => registry.get(runner.extending),
    [Symbol.asyncDispose]: async () => {
      unsubscribe();
      runner[Symbol.dispose]();
      await tasks[Symbol.asyncDispose]();
      registry.dispose();
    },
  };
}

const BUILDING = { _tag: "Building", done: 1, total: 2 } as const;

const CLOUD_PAGES: CloudPages = {
  pages: [],
  state: { _tag: "Ready", updating: false },
  cut: false,
};

const ask = (typed: string) => askOf({ typed, kinds: [], sort: "relevance" });

type Over = Partial<Pick<QueryViewResult, "truncated" | "matchedCount">>;

const result = (
  rows: readonly QueryViewRow[],
  over: Over = {},
): QueryViewResult => ({
  libraries: [],
  query: { filter: null, fields: [], sort: [], limit: null },
  returnedCount: rows.length,
  matchedCount: rows.length,
  truncated: false,
  warnings: [],
  rows,
  ...over,
});

const answered = (rows: readonly QueryViewRow[], over?: Over) =>
  ({ kind: "result", result: result(rows, over) }) as const;

const match = (kind: string, key: string) => ({
  kind,
  key,
  field: "text",
  snippet: "attention",
  ranges: [[0, 9]],
});

const paper = (
  key: string,
  annotations: readonly string[] = [],
  matchCount = annotations.length,
): QueryViewRow => ({
  indexedKey: key,
  values: {
    title: `Paper ${key}`,
    matchCount,
    matches: annotations.map((annotation) => match("annotation", annotation)),
  },
});

const annotation = (key: string): QueryViewRow => ({
  indexedKey: key,
  values: {
    text: "attention",
    comment: "",
    color: "#ffd400",
    "attachment.indexedKey": "PDF22222",
  },
});

const hitKeys = (state: SearchViewState, paperKey: string) =>
  state._tag === "Empty"
    ? []
    : (state.shown?.papers
        .find(({ key }) => key === paperKey)
        ?.hits.map(({ key }) => key) ?? []);

async function answerMore(
  { queries }: Awaited<ReturnType<typeof setup>>,
  firstRead: number,
  annotations: readonly string[],
) {
  (await queries.nth(firstRead)).answer(
    answered([paper("PAPERAAA", annotations, 5)]),
  );
  (await queries.nth(firstRead + 1)).answer(
    answered(annotations.map((key) => annotation(key))),
  );
}

describe("the reads of the Search View", () => {
  it("lists the matching annotations of a PDF with no paper under it, beside those of a paper", async () => {
    using scenario = openScenarioQueries();
    await using h = await setup({ queries: scenario.layer });
    h.runner.ask(ask("color:yellow"));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    expect(hitKeys(h.state(), "PDF2SOLO")).toEqual(["ANN2SOLO"]);
    expect(hitKeys(h.state(), "ART2FULL")).not.toEqual([]);

    h.runner.moreHits(
      shownOf(h.state())!.papers.find(({ key }) => key === "PDF2SOLO")!,
    );
    await vi.waitFor(() => expect(h.extending().hits.size).toBe(0));
    expect(hitKeys(h.state(), "PDF2SOLO")).toEqual(["ANN2SOLO"]);
  });

  it("shows the rows of the newest text once both of its reads end, and stops the read of an older text", async () => {
    await using h = await setup();
    h.runner.ask(ask("mem"));
    const older = await h.queries.nth(0);
    h.runner.ask(ask("memo"));
    const papers = await h.queries.nth(1);
    expect(older.interrupted).toBe(true);
    expect(papers.request).toMatchObject({ from: "items", search: "memo" });
    papers.answer(answered([paper("PAPER111", ["ANN11111"])]));
    const hits = await h.queries.nth(2);
    expect(hits.request).toMatchObject({ from: "annotations" });
    expect(h.state()).toMatchObject({ _tag: "Asking", shown: null });
    hits.answer(answered([annotation("ANN11111")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    expect(h.state()).toMatchObject({ shown: { ask: { typed: "memo" } } });
    expect(hitKeys(h.state(), "PAPER111")).toEqual(["ANN11111"]);
    expect(h.states.filter(({ _tag }) => _tag === "Answered")).toHaveLength(1);
  });

  it("shows the other rows while the pages of the PDFs are read", async () => {
    await using h = await setup({ pageSource: "on-device" });
    h.runner.ask(ask("attention"));
    const first = await h.queries.nth(0);
    expect(first.request.searchKinds).not.toContain("page");
    first.answer(answered([paper("PAPER111")]));
    const whole = await h.queries.nth(1);
    expect(whole.request.searchKinds).toContain("page");
    expect(h.state()).toMatchObject({
      _tag: "Asking",
      shown: { papers: [{ key: "PAPER111" }] },
    });
    whole.answer(answered([paper("PAPER222"), paper("PAPER111")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    expect(h.state()).toMatchObject({
      shown: { papers: [{ key: "PAPER222" }, { key: "PAPER111" }] },
    });
  });

  it("shows the rows of the library before ZotLit Cloud answers, then reads them again with its pages, and asks it only for words", async () => {
    const asked: string[] = [];
    const cloud = Promise.withResolvers<CloudPages | null>();
    await using h = await setup({
      pageSource: (words) => {
        asked.push(words);
        return Effect.promise(() => cloud.promise);
      },
    });
    h.runner.ask(ask("author:Posner attention"));
    const library = await h.queries.nth(0);
    expect(library.request.searchKinds).not.toContain("page");
    library.answer(answered([paper("PAPER111")]));
    await vi.waitFor(() =>
      expect(h.state()).toMatchObject({
        _tag: "Asking",
        shown: { papers: [{ key: "PAPER111" }] },
      }),
    );
    expect(h.queries.reads).toHaveLength(1);
    cloud.resolve(CLOUD_PAGES);
    const whole = await h.queries.nth(1);
    expect(whole.request).toMatchObject({ cloudPages: CLOUD_PAGES });
    whole.answer(answered([paper("PAPER111"), paper("PAPER222")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    h.runner.again();
    expect((await h.queries.nth(2)).request).toMatchObject({
      cloudPages: CLOUD_PAGES,
    });
    expect(asked).toEqual(["attention"]);
  });

  it("asks ZotLit Cloud again some time after an answer that it gave while it prepares the texts", async () => {
    vi.useFakeTimers();
    try {
      let searches = 0;
      await using h = await setup({
        pageSource: () =>
          Effect.sync(() => {
            searches += 1;
            return searches === 1
              ? { ...CLOUD_PAGES, state: BUILDING }
              : CLOUD_PAGES;
          }),
      });
      h.runner.ask(ask("attention"));
      for (const at of [0, 1])
        (await h.queries.nth(at)).answer(answered([paper("PAPER111")]));
      await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
      expect(searches).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      (await h.queries.nth(2)).answer(answered([paper("PAPER111")]));
      await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(searches).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the rows of the library when ZotLit Cloud gives no answer, also for a search of only the PDF pages", async () => {
    await using h = await setup({ pageSource: () => Effect.succeed(null) });
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(answered([paper("PAPER111")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    expect(h.queries.reads).toHaveLength(1);
    h.runner.ask(
      askOf({ typed: "attention", kinds: ["page"], sort: "relevance" }),
    );
    const all = await h.queries.nth(1);
    expect(all.request.searchKinds).toContain("item");
    expect(all.request.searchKinds).not.toContain("page");
  });

  it("starts no read after the view closes, also when Show more ends during a read that a change in Zotero asked", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(answered([paper("P1", ["A1"], 5)]));
    (await h.queries.nth(1)).answer(answered([annotation("A1")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    h.runner.again();
    await h.queries.nth(2);
    const state = h.state();
    if (state._tag === "Empty" || state.shown === null)
      throw new Error("The rows are gone.");
    h.runner.moreHits(state.shown.papers[0]!);
    await h.queries.nth(3);
    const before = h.queries.reads.length;
    // The order of SearchView.onClose.
    h.runner[Symbol.dispose]();
    await h.tasks[Symbol.asyncDispose]();
    await h.tasks.settled();
    expect(h.queries.reads).toHaveLength(before);
  });

  it("asks the same text again on a signal once the read in flight ends, and keeps the rows while it reads", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    const first = await h.queries.nth(0);
    h.runner.again();
    expect(h.queries.reads).toHaveLength(1);
    first.answer(answered([paper("PAPER111")]));
    const again = await h.queries.nth(1);
    expect(again.request.search).toBe("attention");
    expect(h.state()).toMatchObject({
      _tag: "Asking",
      shown: { papers: [{ key: "PAPER111" }] },
    });
    again.answer(answered([paper("PAPER111"), paper("PAPER222")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    await h.tasks.settled();
    expect(h.queries.reads).toHaveLength(2);
  });
});

describe("Show more", () => {
  it("adds the next hits of each paper when two reads overlap", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([
        paper("PAPERAAA", ["ANNAAAA1"], 5),
        paper("PAPERBBB", ["ANNBBBB1"], 5),
      ]),
    );
    (await h.queries.nth(1)).answer(
      answered([annotation("ANNAAAA1"), annotation("ANNBBBB1")]),
    );
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    const shown = h.state()._tag === "Answered" ? h.state() : null;
    const [first, second] =
      shown?._tag === "Answered" ? shown.shown.papers : [];
    h.runner.moreHits(first!);
    h.runner.moreHits(second!);
    const moreOfFirst = await h.queries.nth(2);
    const moreOfSecond = await h.queries.nth(3);
    expect(moreOfFirst.request).toMatchObject({
      from: "items",
      search: "attention",
      filter: 'indexedKey == "PAPERAAA"',
    });
    expect(h.extending().hits.get("PAPERAAA")).toBe("loading");
    moreOfSecond.answer(
      answered([paper("PAPERBBB", ["ANNBBBB1", "ANNBBBB2"], 5)]),
    );
    (await h.queries.nth(4)).answer(
      answered([annotation("ANNBBBB1"), annotation("ANNBBBB2")]),
    );
    moreOfFirst.answer(
      answered([paper("PAPERAAA", ["ANNAAAA1", "ANNAAAA2"], 5)]),
    );
    (await h.queries.nth(5)).answer(
      answered([annotation("ANNAAAA1"), annotation("ANNAAAA2")]),
    );
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toEqual(["ANNAAAA1", "ANNAAAA2"]),
    );
    expect(hitKeys(h.state(), "PAPERBBB")).toEqual(["ANNBBBB1", "ANNBBBB2"]);
    expect(h.extending().hits.size).toBe(0);
  });

  it("stops the reads that extend the rows when the text changes", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]),
    );
    (await h.queries.nth(1)).answer(answered([annotation("ANNAAAA1")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    const state = h.state();
    if (state._tag !== "Answered") throw new Error("no rows");
    h.runner.moreHits(state.shown.papers[0]!);
    const more = await h.queries.nth(2);
    h.runner.ask(ask("attention bias"));
    expect(more.interrupted).toBe(true);
    expect(h.extending().hits.size).toBe(0);
  });
});

describe("a signal that asks the same search again", () => {
  const answeredWithMore = async (h: Awaited<ReturnType<typeof setup>>) => {
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]),
    );
    (await h.queries.nth(1)).answer(answered([annotation("ANNAAAA1")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    const state = h.state();
    if (state._tag !== "Answered") throw new Error("no rows");
    h.runner.moreHits(state.shown.papers[0]!);
    await h.queries.nth(2);
  };

  it("reads again the hits that Show more listed before the rows change", async () => {
    await using h = await setup();
    await answeredWithMore(h);
    await answerMore(h, 2, ["ANNAAAA1", "ANNAAAA2", "ANNAAAA3"]);
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toHaveLength(3),
    );
    const before = h.states.length;

    h.runner.again();
    const papers = await h.queries.nth(4);
    expect(papers.request).toMatchObject({ from: "items", limit: 30 });
    papers.answer(answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]));
    (await h.queries.nth(5)).answer(answered([annotation("ANNAAAA1")]));
    const more = await h.queries.nth(6);
    expect(more.request).toMatchObject({
      filter: 'indexedKey == "PAPERAAA"',
      otherMatchesShown: 3,
    });
    await answerMore(h, 6, ["ANNAAAA1", "ANNAAAA2", "ANNAAAA3"]);
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    expect(hitKeys(h.state(), "PAPERAAA")).toEqual([
      "ANNAAAA1",
      "ANNAAAA2",
      "ANNAAAA3",
    ]);
    expect(
      h.states.slice(before).map((state) => hitKeys(state, "PAPERAAA").length),
    ).not.toContain(1);
  });

  it("reads again each page of papers that Show more papers added", async () => {
    await using h = await setup();
    const first = Array.from({ length: 30 }, (_, at) =>
      paper(`PAPER${String(at).padStart(3, "0")}`),
    );
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered(first, { truncated: true, matchedCount: 31 }),
    );
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    h.runner.morePapers();
    const page = await h.queries.nth(1);
    expect(page.request).toMatchObject({ from: "items", rowsFrom: 30 });
    page.answer(answered([paper("PAPERBBB")]));
    await vi.waitFor(() => expect(h.extending().papers).toBeNull());

    h.runner.again();
    const papers = await h.queries.nth(2);
    expect(papers.request).toMatchObject({ from: "items", limit: 60 });
    expect(papers.request).not.toHaveProperty("rowsFrom");
    papers.answer(answered([...first, paper("PAPERBBB")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    const state = h.state();
    expect(state._tag === "Answered" && state.shown.papers).toHaveLength(31);
  });

  it("waits for a Show more that reads, and then keeps its hits", async () => {
    await using h = await setup();
    await answeredWithMore(h);
    h.runner.again();
    expect(h.queries.reads).toHaveLength(3);
    await answerMore(h, 2, ["ANNAAAA1", "ANNAAAA2"]);
    await answerMore(h, 4, ["ANNAAAA1"]);
    expect((await h.queries.nth(6)).request).toMatchObject({
      otherMatchesShown: 2,
    });
  });

  it("stops for a Show more of the person, and asks again after it", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]),
    );
    (await h.queries.nth(1)).answer(answered([annotation("ANNAAAA1")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    h.runner.again();
    const reread = await h.queries.nth(2);
    const state = h.state();
    if (state._tag === "Empty" || !state.shown) throw new Error("no rows");
    h.runner.moreHits(state.shown.papers[0]!);
    expect(reread.interrupted).toBe(true);
    await answerMore(h, 3, ["ANNAAAA1", "ANNAAAA2"]);
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toEqual(["ANNAAAA1", "ANNAAAA2"]),
    );
    const again = await h.queries.nth(5);
    expect(again.request).toMatchObject({ from: "items", search: "attention" });
  });
});

describe("the page texts of the papers below the screen", () => {
  const pages = (key: string, text: string | null): QueryViewRow => ({
    indexedKey: key,
    values: {
      title: `Paper ${key}`,
      matchCount: 1,
      matches: [
        {
          kind: "page",
          key: `PDF${key}`,
          field: "page",
          pageIndex: 6,
          snippet: text ?? "",
          ranges: [],
          ...(text !== null && {
            anchor: {
              exact: "",
              prefix: "",
              suffix: "",
              hint: { kind: "pdf", pageIndex: 6 },
            },
          }),
        },
      ],
    },
  });
  const texts = (state: SearchViewState) =>
    state._tag === "Empty"
      ? []
      : state.shown?.papers.map(({ hits: [hit] }) =>
          hit?.kind === "page" ? (hit.text?.text ?? null) : undefined,
        );
  const answeredPages = async (h: Awaited<ReturnType<typeof setup>>) => {
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([pages("P1", "first"), pages("P2", null), pages("P3", null)]),
    );
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
  };

  it("reads them one time when the papers come near the screen, and keeps the other papers", async () => {
    await using h = await setup();
    await answeredPages(h);
    expect(texts(h.state())).toEqual(["first", null, null]);
    h.runner.readPageTexts(["P2"]);
    h.runner.readPageTexts(["P2"]);
    const read = await h.queries.nth(1);
    expect(read.request).toMatchObject({
      search: "attention",
      searchKinds: ["page"],
      filter: '["P2"].contains(indexedKey)',
      fields: ["matches"],
    });
    read.answer(answered([pages("P2", "second")]));
    await vi.waitFor(() =>
      expect(texts(h.state())).toEqual(["first", "second", null]),
    );
    expect(h.queries.reads).toHaveLength(2);
  });

  it("marks the hits of a PDF whose file only a computer has as they arrive, with one ask for all the papers of the answer", async () => {
    await using h = await setup({ withoutFile: ["PDFP2"] });
    await answeredPages(h);
    const marks = () =>
      shownOf(h.state())?.papers.map(
        ({ hits: [hit] }) => hit?.kind === "page" && hit.isWithoutFile,
      );
    expect(marks()).toEqual([false, true, false]);
    h.runner.readPageTexts(["P2"]);
    (await h.queries.nth(1)).answer(answered([pages("P2", "second")]));
    await vi.waitFor(() =>
      expect(texts(h.state())).toEqual(["first", "second", null]),
    );
    expect(marks(), "after its text came").toEqual([false, true, false]);
    expect(h.fileAsks).toEqual([["PDFP1", "PDFP2", "PDFP3"]]);
  });

  it("keeps the rows as they are when the read finds no text, so that the view does not ask again", async () => {
    await using h = await setup();
    await answeredPages(h);
    const before = h.state();
    h.runner.readPageTexts(["P2"]);
    (await h.queries.nth(1)).answer(answered([]));
    await h.tasks.settled();
    expect(shownOf(h.state())).toBe(shownOf(before));
  });

  it("goes on with a new read of the same search, and stops when the text changes", async () => {
    await using h = await setup();
    await answeredPages(h);
    h.runner.again();
    const again = await h.queries.nth(1);
    h.runner.readPageTexts(["P2"]);
    const read = await h.queries.nth(2);
    expect(again.interrupted).toBe(false);
    h.runner.ask(ask("attention bias"));
    expect(read.interrupted).toBe(true);
  });
});
