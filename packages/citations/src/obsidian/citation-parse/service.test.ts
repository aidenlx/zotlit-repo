import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import { makeGraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";

import { makeParseHarness } from "#__fixtures__/citation-parse.ts";

it.effect(
  "starts the parse worker after the plugin has started, not while the graph builds",
  () =>
    Effect.gen(function* () {
      const spawned = vi.fn();
      vi.stubGlobal(
        "Worker",
        class extends EventTarget {
          constructor() {
            super();
            spawned();
          }
          postMessage() {}
          terminate() {}
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => vi.unstubAllGlobals()),
      );
      const graph = makeGraphBuilt();
      yield* makeParseHarness(true, graph.layer);
      yield* TestClock.withLive(Effect.sleep("10 millis"));
      expect(spawned).not.toHaveBeenCalled();
      graph.settle();
      yield* TestClock.withLive(Effect.sleep("10 millis"));
      expect(spawned).toHaveBeenCalledOnce();
    }),
);
