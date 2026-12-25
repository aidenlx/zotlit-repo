import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";

import { makeCitingReads } from "./reads.ts";

import {
  citing,
  counts,
  heldCitingPapers,
} from "#__fixtures__/citing-papers.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { citedCount, listOf } from "#core/citing-papers/citing.ts";

async function setup() {
  const { counting, listing, layer } = heldCitingPapers();
  const context = await Effect.runPromise(
    Layer.build(
      Layer.mergeAll(
        layerUnreadViewServices,
        Layer.mock(LibraryScope, {
          effective: Effect.succeed({ mode: "all" as const }),
        }),
        layer,
      ) as Layer.Layer<ViewServices>,
    ).pipe(Effect.scoped),
  );
  const registry = makeViewRegistry(context, { idleTTL: 0 });
  const tasks = makeViewRunner(registry);
  const reads = makeCitingReads(registry, tasks);
  const state = () => registry.get(reads.state);
  return {
    counting,
    listing,
    reads,
    count: (paper: string) => citedCount(state(), paper),
    list: (paper: string) => listOf(state(), paper),
    settled: () => tasks.settled(),
    [Symbol.asyncDispose]: async () => {
      reads[Symbol.dispose]();
      await tasks[Symbol.asyncDispose]();
      registry.dispose();
    },
  };
}

describe("the citing papers of the counted papers", () => {
  it("drops the counts of older papers that come after the counts of the next", async () => {
    await using h = await setup();
    h.reads.count(["OLD"]);
    const older = await h.counting.nth(0);
    h.reads.count(["NEW"]);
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
    h.reads.count(["CITED"]);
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
    await h.settled();
    expect(h.list("CITED")).toEqual({
      _tag: "Read",
      papers: [citing("B"), citing("C")],
    });
  });

  it("has no count after a failed read, and reads a failed list again on request", async () => {
    await using h = await setup();
    h.reads.count(["CITED"]);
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

    h.reads.count(["CITED"]);
    (await h.counting.nth(1)).fail();
    await h.settled();
    expect(h.count("CITED")).toBe(0);
  });

  it("closes a list when the counts are cleared, and drops its late answer", async () => {
    await using h = await setup();
    h.reads.count(["CITED"]);
    (await h.counting.nth(0)).answer(counts({ CITED: 1 }));
    await h.settled();
    h.reads.toggle("CITED");
    const late = await h.listing.nth(0);
    h.reads.clear();
    h.reads.count(["CITED"]);
    (await h.counting.nth(1)).answer(counts({ CITED: 1 }));
    late.answer([citing("A")]);
    await h.settled();
    expect(h.count("CITED")).toBe(1);
    expect(h.list("CITED")).toBeNull();
  });
});
