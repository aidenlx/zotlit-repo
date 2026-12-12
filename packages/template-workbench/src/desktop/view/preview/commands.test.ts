import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Queue } from "effect";
import { vi } from "vitest";

import { scopedViewRunner } from "@zotlit/obsidian-kit/__fixtures__/view-runner.ts";
import type { ZoteroReadLease } from "@zotlit/zotero-reads/client/service.ts";

import { makePreviewRenderer } from "./render.ts";

import {
  createRenderFixture,
  PROFILE_SOURCE,
} from "#__fixtures__/view/preview/render.ts";
import { getSampleItem } from "#core/workbench-ui/selection-data.ts";

describe("preview render commands", () => {
  it.effect("interrupts the render's reads when its view closes", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(
        Effect.promise(() => createRenderFixture()),
      );
      const pending = Promise.withResolvers<ZoteroReadLease>();
      const asked = yield* Queue.unbounded<void>();
      const acquire = vi
        .spyOn(fixture.deps.zoteroReads, "acquireRead")
        .mockImplementation(() => {
          Queue.offerUnsafe(asked, undefined);
          return pending.promise;
        });
      const runner = yield* scopedViewRunner(fixture.deps.registry);
      const render = runner.run(
        makePreviewRenderer(fixture.deps).render({
          source: PROFILE_SOURCE,
          snapshot: fixture.snapshot,
        }),
      );
      yield* Queue.take(asked);
      yield* Queue.take(asked);
      expect(acquire).toHaveBeenCalledTimes(2);
      yield* Effect.promise(() => runner[Symbol.asyncDispose]());
      const renderResult = yield* Fiber.await(render);
      expect(Exit.hasInterrupts(renderResult)).toBe(true);
      yield* fixture.cancel;
      yield* fixture.cancel;
      expect(fixture.cancelled).toHaveLength(2);
    }),
  );

  it.effect("renders successive drafts on one view's runner", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireDisposable(
        Effect.promise(() => createRenderFixture()),
      );
      const runner = yield* scopedViewRunner(fixture.deps.registry);
      const renderer = makePreviewRenderer(fixture.deps);
      const snapshot = getSampleItem("sample:book")!;
      const first = yield* Fiber.join(
        runner.run(renderer.render({ source: PROFILE_SOURCE, snapshot })),
      );
      expect(first.creationBody).toContain("Personal space.");
      const second = yield* Fiber.join(
        runner.run(
          renderer.render({
            source: PROFILE_SOURCE.replace("Personal space.", "Second draft."),
            snapshot,
          }),
        ),
      );
      expect(second.creationBody).toContain("Second draft.");
    }),
  );
});
