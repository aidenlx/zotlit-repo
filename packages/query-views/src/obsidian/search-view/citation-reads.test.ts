import type { Paper, Shown } from "#core/search-view/model.ts";
import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { CitationTerm } from "@zotlit/item-query";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";

import { makeCitationReads } from "./citation-reads.ts";

import { heldCitingPapers, mentionIn } from "#__fixtures__/citing-papers.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { citationLines } from "#core/search-view/citation-lines.ts";
import { askOf } from "#core/search-view/model.ts";

const RIVERS: CitationTerm = { key: "cites", papers: ["R"], name: "Rivers" };

const shown = (
  papers: readonly string[],
  { updating = false }: { updating?: boolean } = {},
): Shown => ({
  ask: askOf({ typed: "cites:R", kinds: [], sort: "relevance" }),
  papers: papers.map((key) => ({ key }) as Paper),
  search: {
    terms: [],
    conditions: [],
    filter: null,
    rest: null,
    hints: [],
    indexes: [
      {
        index: "citations",
        state: { _tag: "Ready", updating },
        cut: false,
      },
    ],
  },
  terms: [[RIVERS]],
  matched: papers.length,
  matchedAtLeast: false,
  more: false,
});

async function setup() {
  const { placing, layer } = heldCitingPapers();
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
  const citations = makeCitationReads(registry, tasks);
  /** The attachment of the line of each paper, or the state of the line. */
  const lines = (...papers: readonly string[]) =>
    papers.map((paper) => {
      const [line] = citationLines(
        [[RIVERS]],
        paper,
        registry.get(citations.places),
      );
      return line?._tag === "Read" ? line.place.attachmentKey : line?._tag;
    });
  return {
    placing,
    citations,
    lines,
    asked: () =>
      placing.reads.map(({ request }) =>
        request.pairs.flatMap(({ citing }) => citing),
      ),
    settled: () => tasks.settled(),
    [Symbol.asyncDispose]: async () => {
      citations[Symbol.dispose]();
      await tasks[Symbol.asyncDispose]();
      registry.dispose();
    },
  };
}

const FIRST = { again: false };
const AGAIN = { again: true };

describe("the places of the citations of the shown papers", () => {
  it("reads only the papers that a longer list or a changed search adds", async () => {
    await using h = await setup();
    h.citations.read(shown(["A"]), FIRST);
    expect(h.lines("A")).toEqual(["Reading"]);
    (await h.placing.nth(0)).answer([mentionIn("A")]);
    await vi.waitFor(() => expect(h.lines("A")).toEqual(["AP"]));

    h.citations.read(shown(["A", "B"]), FIRST);
    expect(h.lines("A", "B")).toEqual(["AP", "Reading"]);
    (await h.placing.nth(1)).answer([mentionIn("B")]);
    await h.settled();
    h.citations.read(shown(["B"]), FIRST);
    expect(h.lines("B")).toEqual(["BP"]);
    expect(h.asked()).toEqual([["A"], ["B"]]);
  });

  it("reads all papers again after a change of the library, and shows the old lines until then", async () => {
    await using h = await setup();
    h.citations.read(shown(["A"]), FIRST);
    (await h.placing.nth(0)).answer([mentionIn("A")]);
    await h.settled();

    h.citations.read(shown(["A"], { updating: true }), AGAIN);
    expect(h.asked()).toEqual([["A"]]);

    h.citations.read(shown(["A"]), AGAIN);
    const second = await h.placing.nth(1);
    expect(h.lines("A")).toEqual(["AP"]);
    second.answer([mentionIn("NEW")]);
    await vi.waitFor(() => expect(h.lines("A")).toEqual(["NEWP"]));

    h.citations.read(shown(["A"]), AGAIN);
    (await h.placing.nth(2)).answer([null]);
    await vi.waitFor(() => expect(h.lines("A")).toEqual([undefined]));
  });

  it("keeps the lines that it has and shows no line for the others when the read fails", async () => {
    await using h = await setup();
    h.citations.read(shown(["A"]), FIRST);
    (await h.placing.nth(0)).answer([mentionIn("A")]);
    await h.settled();
    h.citations.read(shown(["A", "B"]), AGAIN);
    (await h.placing.nth(1)).fail();
    await h.settled();
    expect(h.lines("A", "B")).toEqual(["AP", undefined]);
  });
});
