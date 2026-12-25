/* oxlint-disable zotlit-effect-tests/no-effect-run-in-test, zotlit-tests/no-fixed-wait, zotlit-tests/no-real-clock -- this probe measures real time. It stays on the measuring branch. */
import type {
  QueryViewOutcome,
  QueryViewRequest,
} from "#worker/item-query/query-view.ts";
import { Effect, Layer } from "effect";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";

import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";

import { makeSearchRunner } from "./runner.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { askOf } from "#core/search-view/model.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

const PAPERS_MS = 35;
const ANSWER: QueryViewOutcome = {
  kind: "result",
  result: {
    libraries: [],
    query: { filter: null, fields: [], sort: [], limit: null },
    returnedCount: 0,
    matchedCount: 0,
    truncated: false,
    warnings: [],
    rows: [],
  },
};
it.each([15, 50, 100, 150, 250])(
  "rests as long as the last page read of %i ms took, at most 150 ms, before it reads the pages of the next search",
  async (pageMs) => {
    const reads: { pages: boolean; start: number; end: number }[] = [];
    const run = (request: QueryViewRequest) =>
      Effect.promise(async (): Promise<QueryViewOutcome> => {
        const pages = request.searchKinds?.includes("page") ?? false;
        const start = performance.now();
        await delay(pages ? pageMs : PAPERS_MS);
        reads.push({ pages, start, end: performance.now() });
        return ANSWER;
      });
    const context = await Effect.runPromise(
      Layer.build(
        Layer.mergeAll(
          layerUnreadViewServices,
          Layer.mock(QueryService, { run }),
        ) as Layer.Layer<ViewServices>,
      ).pipe(Effect.scoped),
    );
    const registry = makeViewRegistry(context, { idleTTL: 0 });
    const tasks = makeViewRunner(registry);
    const runner = makeSearchRunner(registry, tasks, () => true);
    const rests: number[] = [];
    for (const typed of ["焦虑", "研究", "抑郁", "焦虑"]) {
      reads.length = 0;
      runner.ask(askOf({ typed, kinds: [], sort: "relevance" }));
      await vi.waitFor(
        () => expect(reads.some(({ pages }) => pages)).toBe(true),
        { interval: 2, timeout: 3000 },
      );
      const before = reads.findLast(({ pages }) => !pages)!;
      rests.push(reads.find(({ pages }) => pages)!.start - before.end);
      await delay(60);
    }
    runner[Symbol.dispose]();
    await tasks[Symbol.asyncDispose]();
    registry.dispose();
    const [first, ...later] = rests;
    expect(first).toBeLessThan(15);
    for (const rest of later)
      expect(Math.abs(rest - Math.min(pageMs, 150))).toBeLessThan(15);
  },
);
