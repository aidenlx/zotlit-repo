import type { SearchViewState, Shown } from "#core/search-view/model.ts";
import { Effect, Layer } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vitest";

import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import type {
  CitingPaper,
  CitingPaperCounts,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import { makeCitingReads } from "./citing-reads.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { citedCount, listOf } from "#core/search-view/citing.ts";
import { askOf, EMPTY } from "#core/search-view/model.ts";

/** Reads that wait until the test answers them. */
function held<Request, Answer>() {
  const reads: {
    readonly request: Request;
    readonly answer: (answer: Answer) => void;
    readonly fail: () => void;
  }[] = [];
  return {
    reads,
    run: (request: Request) =>
      Effect.callback<Answer, DbUnavailable>((resume) => {
        reads.push({
          request,
          answer: (answer) => resume(Effect.succeed(answer)),
          fail: () => resume(Effect.fail(DbUnavailable.make({ message: "" }))),
        });
      }),
    nth: (at: number) =>
      vi.waitFor(
        () => {
          const read = reads[at];
          if (!read) throw new Error(`read ${at} has not started`);
          return read;
        },
        { timeout: 3000 },
      ),
  };
}

const answered = (typed: string, keys: readonly string[]): SearchViewState => {
  const ask = askOf({ typed, kinds: [], sort: "relevance" });
  const shown: Shown = {
    ask,
    papers: keys.map((key) => ({
      key,
      title: { text: key, ranges: [] },
      meta: { creators: null, year: null },
      pdf: true,
      matchCount: 0,
      hits: [],
      listed: 0,
      exhausted: true,
    })),
    search: null,
    matched: keys.length,
    matchedAtLeast: false,
    more: false,
  };
  return { _tag: "Answered", ask, shown };
};

const counts = (
  of: Record<string, number>,
  settled = true,
): CitingPaperCounts => ({ counts: new Map(Object.entries(of)), settled });

const citing = (indexedKey: string): CitingPaper => ({
  indexedKey,
  title: indexedKey,
  attachmentKey: `${indexedKey}P`,
  pageIndex: 0,
  pageLabel: null,
  text: { text: "", ranges: [] },
});

async function setup() {
  const counting = held<
    { readonly papers: readonly string[] },
    CitingPaperCounts
  >();
  const listing = held<{ readonly paper: string }, readonly CitingPaper[]>();
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        Layer.mock(LibraryScope, {
          effective: Effect.succeed({ mode: "all" as const }),
        }),
        Layer.mock(ZoteroReads, {
          reads: stubService<ZoteroReadsApi>("ZoteroReadsApi", {
            CitingPaperCounts:
              counting.run as ZoteroReadsApi["CitingPaperCounts"],
            CitingPapers: listing.run as ZoteroReadsApi["CitingPapers"],
          }),
        }),
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  const tasks = makeViewRunner(registry);
  const search = Atom.make<SearchViewState>(EMPTY);
  const release = registry.mount(search);
  const reads = makeCitingReads(registry, tasks, search);
  const state = () => registry.get(reads.state);
  return {
    counting,
    listing,
    reads,
    show: (next: SearchViewState) => registry.set(search, next),
    count: (paper: string) => citedCount(state(), paper),
    list: (paper: string) => listOf(state(), paper),
    settled: () => tasks.settled(),
    [Symbol.asyncDispose]: async () => {
      reads[Symbol.dispose]();
      await tasks[Symbol.asyncDispose]();
      release();
      registry.dispose();
    },
  };
}

describe("the citing papers of an answer", () => {
  it("drops the counts of an older answer that come after the next answer", async () => {
    await using h = await setup();
    h.show(answered("mem", ["OLD"]));
    const older = await h.counting.nth(0);
    h.show(answered("memo", ["NEW"]));
    const newer = await h.counting.nth(1);
    newer.answer(counts({ NEW: 2 }));
    await vi.waitFor(() => expect(h.count("NEW")).toBe(2));
    older.answer(counts({ OLD: 9 }));
    await h.settled();
    expect(h.counting.reads.map(({ request }) => request.papers)).toEqual([
      ["OLD"],
      ["NEW"],
    ]);
    expect([h.count("OLD"), h.count("NEW")]).toEqual([0, 2]);
  });

  it("counts again until the counts are settled, and reads an open list again when its count changes", async () => {
    await using h = await setup();
    h.show(answered("memory", ["CITED"]));
    (await h.counting.nth(0)).answer(counts({ CITED: 1 }, false));
    await vi.waitFor(() => expect(h.count("CITED")).toBe(1));
    h.reads.toggle("CITED");
    (await h.listing.nth(0)).answer([citing("A")]);

    (await h.counting.nth(1)).answer(counts({ CITED: 2 }, false));
    const list = await h.listing.nth(1);
    expect(h.count("CITED")).toBe(1);
    list.answer([citing("A"), citing("B")]);
    await vi.waitFor(() => expect(h.count("CITED")).toBe(2));

    (await h.counting.nth(2)).answer(counts({ CITED: 2 }));
    (await h.listing.nth(2)).answer([citing("B"), citing("C")]);
    // Ends only when no read and no wait for the next read is left.
    await h.settled();
    expect(h.list("CITED")).toEqual({
      _tag: "Read",
      papers: [citing("B"), citing("C")],
    });
  });

  it("has no count after a failed read, and reads a failed list again on request", async () => {
    await using h = await setup();
    h.show(answered("memory", ["CITED"]));
    (await h.counting.nth(0)).answer(counts({ CITED: 1 }));
    await h.settled();
    h.reads.toggle("CITED");
    (await h.listing.nth(0)).fail();
    await h.settled();
    expect(h.list("CITED")).toEqual({ _tag: "Failed" });
    h.reads.retry("CITED");
    (await h.listing.nth(1)).answer([citing("A")]);
    await h.settled();
    expect(h.list("CITED")).toEqual({ _tag: "Read", papers: [citing("A")] });

    h.show(answered("memories", ["CITED"]));
    (await h.counting.nth(1)).fail();
    await h.settled();
    expect(h.count("CITED")).toBe(0);
  });
});
