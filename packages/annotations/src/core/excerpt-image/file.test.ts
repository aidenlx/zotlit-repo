import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { openExcerptFile } from "./file.ts";

it.effect(
  "bounds a cancelled open and closes the handle when it arrives later",
  () =>
    Effect.gen(function* () {
      const opening = yield* Deferred.make<FileSystem.File>();
      const started = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      const platform = Layer.succeed(
        FileSystem.FileSystem,
        FileSystem.makeNoop({
          open: () =>
            Effect.acquireRelease(
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(opening)),
              ),
              () => Deferred.succeed(closed, undefined),
            ),
        }),
      );
      const fiber = yield* openExcerptFile("/late.pdf").pipe(
        Effect.scoped,
        Effect.provide(platform),
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      const interrupted = yield* Fiber.interrupt(fiber).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust(5_000);
      yield* Fiber.join(interrupted);
      const fiberResult = yield* Fiber.await(fiber);
      expect(Exit.isFailure(fiberResult)).toBe(true);
      yield* Deferred.succeed(
        opening,
        stubService<FileSystem.File>("Late PDF", {}),
      );
      yield* Deferred.await(closed);
    }),
);

it.effect("bounds a file close while its cleanup keeps ownership", () =>
  Effect.gen(function* () {
    const closing = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    const platform = Layer.succeed(
      FileSystem.FileSystem,
      FileSystem.makeNoop({
        open: () =>
          Effect.acquireRelease(
            Effect.succeed(stubService<FileSystem.File>("PDF", {})),
            () =>
              Deferred.succeed(closing, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(Deferred.succeed(closed, undefined)),
              ),
          ),
      }),
    );
    const fiber = yield* openExcerptFile("/paper.pdf").pipe(
      Effect.scoped,
      Effect.provide(platform),
      Effect.forkChild,
    );
    yield* Deferred.await(closing);
    yield* TestClock.adjust(5_000);
    yield* Fiber.join(fiber);
    const isDone = yield* Deferred.isDone(closed);
    expect(isDone).toBe(false);
    yield* Deferred.succeed(release, undefined);
    yield* Deferred.await(closed);
  }),
);
