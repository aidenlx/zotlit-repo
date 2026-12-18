import type { Ask, SearchViewState } from "#core/search-view/model.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import { Duration, Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { SearchIndexCoverage } from "@zotlit/item-query";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";

import { makeSearchRunner } from "./runner.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { diagnostic } from "#worker/item-query/contract.ts";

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

async function setup({ poll }: { poll?: Duration.Input } = {}) {
  const queries = heldQueries();
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        Layer.mock(QueryService, { run: queries.run }),
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  const tasks = makeViewRunner(registry);
  const runner = makeSearchRunner(registry, tasks, { poll });
  const states: SearchViewState[] = [];
  const unsubscribe = registry.subscribe(runner.state, (state) =>
    states.push(state),
  );
  return {
    queries,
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

const ask = (text: string): Ask => ({ text, kinds: [], sort: "relevance" });

type Over = Partial<
  Pick<QueryViewResult, "truncated" | "matchedCount" | "search">
>;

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

const annotation = (key: string, matched = false): QueryViewRow => ({
  indexedKey: key,
  values: {
    text: "attention",
    comment: "",
    color: "#ffd400",
    "attachment.indexedKey": "PDF22222",
    ...(matched && { matches: [match("annotation", key)] }),
  },
});

const indexes = (units: SearchIndexCoverage["state"]) => ({
  search: {
    terms: [],
    conditions: [],
    filter: null,
    rest: null,
    hints: [],
    indexes: [
      {
        index: "items",
        state: { _tag: "Ready", updating: false },
        cut: false,
      },
      { index: "units", state: units, cut: false },
    ] satisfies SearchIndexCoverage[],
  },
});

const hitKeys = (state: SearchViewState, paperKey: string) =>
  state._tag === "Empty"
    ? []
    : (state.shown?.papers
        .find(({ key }) => key === paperKey)
        ?.hits.map(({ key }) => key) ?? []);

describe("the reads of the Search View", () => {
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
    expect(h.state()).toMatchObject({ shown: { ask: { text: "memo" } } });
    expect(hitKeys(h.state(), "PAPER111")).toEqual(["ANN11111"]);
    expect(h.states.filter(({ _tag }) => _tag === "Answered")).toHaveLength(1);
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

  it("keeps the rows of the last answer when the answer of a later text fails", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(answered([paper("PAPER111")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    h.runner.ask(ask("attention -(a b)"));
    const fault = diagnostic("invalid-argument", "A sentence of the engine.");
    (await h.queries.nth(1)).answer({ kind: "failed", diagnostic: fault });
    await vi.waitFor(() => expect(h.state()._tag).toBe("Faulted"));
    expect(h.state()).toMatchObject({
      ask: { text: "attention -(a b)" },
      fault: { text: "attention -(a b)", problem: { problem: "form" } },
      shown: { ask: { text: "attention" }, papers: [{ key: "PAPER111" }] },
    });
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

  it("asks again after each pause while the index of annotations and abstracts builds, and stops once it is ready", async () => {
    await using h = await setup({ poll: Duration.millis(1) });
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([], indexes({ _tag: "Building", done: 1, total: 9 })),
    );
    const again = await h.queries.nth(1);
    expect(again.request.search).toBe("attention");
    again.answer(answered([], indexes({ _tag: "Ready", updating: false })));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    await h.tasks.settled();
    expect(h.queries.reads).toHaveLength(2);
  });
});

describe("Show more", () => {
  it("adds the next hits of each paper when two reads overlap, and marks a read that failed", async () => {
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
      from: "annotations",
      search: "attention",
      filter: 'item.indexedKey == "PAPERAAA"',
    });
    expect(h.extending().hits.get("PAPERAAA")).toBe("loading");
    moreOfSecond.answer(answered([annotation("ANNBBBB2", true)]));
    moreOfFirst.answer(answered([annotation("ANNAAAA2", true)]));
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toEqual(["ANNAAAA1", "ANNAAAA2"]),
    );
    expect(hitKeys(h.state(), "PAPERBBB")).toEqual(["ANNBBBB1", "ANNBBBB2"]);
    expect(h.extending().hits.size).toBe(0);

    const latest = h.state();
    if (latest._tag !== "Answered") throw new Error("no rows");
    h.runner.moreHits(latest.shown.papers[0]!);
    (await h.queries.nth(4)).answer({
      kind: "failed",
      diagnostic: diagnostic("database-error", "The database is busy."),
    });
    await vi.waitFor(() =>
      expect(h.extending().hits.get("PAPERAAA")).toBe("failed"),
    );
    expect(hitKeys(h.state(), "PAPERAAA")).toEqual(["ANNAAAA1", "ANNAAAA2"]);
  });

  it("reads the next page of papers and its hits, and adds them below the papers it shows", async () => {
    await using h = await setup();
    h.runner.ask(ask("attention"));
    (await h.queries.nth(0)).answer(
      answered([paper("PAPERAAA")], { truncated: true, matchedCount: 2 }),
    );
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    h.runner.morePapers();
    const page = await h.queries.nth(1);
    expect(page.request).toMatchObject({ from: "items", rowsFrom: 30 });
    expect(h.extending().papers).toBe("loading");
    page.answer(answered([paper("PAPERBBB", ["ANNBBBB1"])]));
    (await h.queries.nth(2)).answer(answered([annotation("ANNBBBB1")]));
    await vi.waitFor(() => expect(h.extending().papers).toBeNull());
    const state = h.state();
    expect(
      state._tag === "Answered" && state.shown.papers.map(({ key }) => key),
    ).toEqual(["PAPERAAA", "PAPERBBB"]);
    expect(hitKeys(state, "PAPERBBB")).toEqual(["ANNBBBB1"]);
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
    return h.queries.nth(2);
  };

  it("reads again the hits that Show more listed before the rows change", async () => {
    await using h = await setup();
    (await answeredWithMore(h)).answer(
      answered([annotation("ANNAAAA2", true), annotation("ANNAAAA3", true)]),
    );
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toHaveLength(3),
    );
    const before = h.states.length;

    h.runner.again();
    const papers = await h.queries.nth(3);
    expect(papers.request).toMatchObject({ from: "items", limit: 30 });
    papers.answer(answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]));
    (await h.queries.nth(4)).answer(answered([annotation("ANNAAAA1")]));
    const more = await h.queries.nth(5);
    expect(more.request).toMatchObject({
      from: "annotations",
      filter: 'item.indexedKey == "PAPERAAA"',
      limit: 3,
    });
    more.answer(
      answered([
        annotation("ANNAAAA1", true),
        annotation("ANNAAAA2", true),
        annotation("ANNAAAA3", true),
      ]),
    );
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
    (await h.queries.nth(1)).answer(answered([paper("PAPERBBB")]));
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
    const more = await answeredWithMore(h);
    h.runner.again();
    expect(h.queries.reads).toHaveLength(3);
    more.answer(answered([annotation("ANNAAAA2", true)]));
    const papers = await h.queries.nth(3);
    papers.answer(answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]));
    (await h.queries.nth(4)).answer(answered([annotation("ANNAAAA1")]));
    expect((await h.queries.nth(5)).request).toMatchObject({ limit: 2 });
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
    (await h.queries.nth(3)).answer(answered([annotation("ANNAAAA2", true)]));
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toEqual(["ANNAAAA1", "ANNAAAA2"]),
    );
    const again = await h.queries.nth(4);
    expect(again.request).toMatchObject({ from: "items", search: "attention" });
  });

  it("starts fresh for a new sort", async () => {
    await using h = await setup();
    (await answeredWithMore(h)).answer(
      answered([annotation("ANNAAAA2", true)]),
    );
    await vi.waitFor(() =>
      expect(hitKeys(h.state(), "PAPERAAA")).toHaveLength(2),
    );
    h.runner.ask({ ...ask("attention"), sort: "year" });
    (await h.queries.nth(3)).answer(
      answered([paper("PAPERAAA", ["ANNAAAA1"], 5)]),
    );
    (await h.queries.nth(4)).answer(answered([annotation("ANNAAAA1")]));
    await vi.waitFor(() => expect(h.state()._tag).toBe("Answered"));
    await h.tasks.settled();
    expect(h.queries.reads).toHaveLength(5);
    expect(hitKeys(h.state(), "PAPERAAA")).toEqual(["ANNAAAA1"]);
  });
});
