import { it } from "@effect/vitest";
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, vi } from "vitest";

import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";

import { testNotifier } from "./__fixtures__/notifier.ts";
import { LegacyPortError } from "./legacy-port.ts";
import type { NoticeMessage } from "./notifier.ts";
import {
  noticeFibers,
  Notifier,
  reportOutcome,
  withProgress,
} from "./notifier.ts";

const reach = <A>(
  ref: SubscriptionRef.SubscriptionRef<A>,
  holds: (value: A) => boolean,
) =>
  SubscriptionRef.changes(ref).pipe(
    Stream.filter((value) => holds(value)),
    Stream.take(1),
    Stream.runDrain,
  );

const observedNotifier = Effect.fnUntraced(function* () {
  const notifier = testNotifier();
  const messages = yield* SubscriptionRef.make(0);
  const released = yield* SubscriptionRef.make(0);
  const sleeps = yield* SubscriptionRef.make<ReadonlyArray<number>>([]);
  const clock = yield* Clock.Clock;
  const sleep = clock.sleep.bind(clock);
  const sleepSpy = vi.spyOn(clock, "sleep").mockImplementation((duration) =>
    Effect.andThen(
      SubscriptionRef.update(sleeps, (armed) => [
        ...armed,
        Duration.toMillis(duration),
      ]),
      sleep(duration),
    ),
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => sleepSpy.mockRestore()));
  const { service } = notifier;
  return {
    notices: notifier.notices,
    layer: Layer.effect(
      Notifier,
      noticeFibers({
        show: (message, options) => service.show(message, options),
        progress: Effect.andThen(
          Effect.addFinalizer(() =>
            SubscriptionRef.update(released, (n) => n + 1),
          ),
          Effect.map(service.progress, (notice) => ({
            setMessage: (message: NoticeMessage) =>
              Effect.andThen(
                notice.setMessage(message),
                SubscriptionRef.update(messages, (n) => n + 1),
              ),
          })),
        ),
      }),
    ),
    shown: (count: number) => reach(messages, (n) => n >= count),
    released: reach(released, (n) => n >= 1),
    armed: (duration: Duration.Input) =>
      reach(sleeps, (armed) =>
        armed.includes(Duration.toMillis(Duration.fromInputUnsafe(duration))),
      ),
  };
});

describe("Notifier test layer", () => {
  it.effect("records a shown notice with its duration until it hides", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const notice = yield* Notifier.use((n) =>
        n.show("Refreshed", { duration: 2000 }),
      ).pipe(Effect.provide(notifier.layer));

      expect(notifier.notices).toEqual([
        { messages: ["Refreshed"], duration: 2000, hidden: false },
      ]);
      yield* notice.setMessage("Refreshed again");
      yield* notice.hide;
      expect(notifier.notices).toEqual([
        {
          messages: ["Refreshed", "Refreshed again"],
          duration: 2000,
          hidden: true,
        },
      ]);
    }),
  );

  it.effect(
    "shows a progress notice on its first message and hides it on release",
    () =>
      Effect.gen(function* () {
        const notifier = testNotifier();
        const scopeResult = yield* Effect.scope;
        const scope = yield* Scope.fork(scopeResult);
        const progress = yield* Notifier.use((n) => n.progress).pipe(
          Effect.provide(notifier.layer),
          Scope.provide(scope),
        );

        expect(notifier.notices).toEqual([]);
        yield* progress.setMessage("Refreshing");
        yield* progress.setMessage("Refreshed");
        expect(notifier.notices).toEqual([
          { messages: ["Refreshing", "Refreshed"], duration: 0, hidden: false },
        ]);

        yield* Scope.close(scope, Exit.void);
        expect(notifier.notices[0]?.hidden).toBe(true);
      }),
  );

  it.effect("shows nothing for a progress notice that got no message", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* Effect.scoped(
        Notifier.use((n) => n.progress).pipe(Effect.provide(notifier.layer)),
      );
      expect(notifier.notices).toEqual([]);
    }),
  );
});

describe("reportOutcome", () => {
  const copy = {
    success: (result: string) =>
      result === "" ? undefined : `Done: ${result}`,
    error: (error: unknown) => `Failed: ${String(error)}`,
  };

  it.effect("shows the success message for 2 seconds", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* reportOutcome(Effect.succeed("Methods"), copy).pipe(
        Effect.provide(notifier.layer),
      );
      expect(notifier.notices).toEqual([
        { messages: ["Done: Methods"], duration: 2000, hidden: false },
      ]);
    }),
  );

  it.effect("shows nothing for a result without a message", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* reportOutcome(Effect.succeed(""), copy).pipe(
        Effect.provide(notifier.layer),
      );
      expect(notifier.notices).toEqual([]);
    }),
  );

  it.effect("shows the error message for 4 seconds", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* reportOutcome(Effect.fail("disk full"), copy).pipe(
        Effect.provide(notifier.layer),
      );
      expect(notifier.notices).toEqual([
        { messages: ["Failed: disk full"], duration: 4000, hidden: false },
      ]);
    }),
  );

  it.effect("shows nothing when the task aborts", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* reportOutcome(
        Effect.promise(() => Promise.reject(new AbortError("Cancelled"))),
        copy,
      ).pipe(Effect.provide(notifier.layer));
      expect(notifier.notices).toEqual([]);
    }),
  );

  it.effect("shows nothing when the user cancels the task", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* reportOutcome(Effect.fail(UserCancelled.make()), copy).pipe(
        Effect.provide(notifier.layer),
      );
      expect(notifier.notices).toEqual([]);
    }),
  );

  it.effect("shows the error message when a typed failure wraps an abort", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      yield* reportOutcome(
        Effect.fail(
          LegacyPortError.make({ step: "open", cause: new AbortError() }),
        ),
        { ...copy, error: () => "Failed" },
      ).pipe(Effect.provide(notifier.layer));
      expect(notifier.notices).toEqual([
        { messages: ["Failed"], duration: 4000, hidden: false },
      ]);
    }),
  );

  it.effect("passes an interrupt on without a notice", () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const fiber = yield* reportOutcome(Effect.never, copy).pipe(
        Effect.provide(notifier.layer),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(notifier.notices).toEqual([]);
    }),
  );
});

describe("withProgress", () => {
  const copy = {
    loading: "Creating",
    success: (result: string) => `Created ${result}`,
    error: "Failed",
  };

  it.effect(
    "returns the task's result while its notice stays, until the Notifier's layer closes",
    () =>
      Effect.gen(function* () {
        const notifier = yield* observedNotifier();
        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(notifier.layer, scope);
        const task = Effect.sleep("1 second").pipe(Effect.as("Paper"));
        const fiber = yield* withProgress(task, copy).pipe(
          Effect.provideContext(context),
          Effect.forkChild,
        );
        yield* notifier.armed("1 second");
        yield* TestClock.adjust("1 second");

        const fiberResult = yield* Fiber.join(fiber);
        expect(fiberResult).toBe("Paper");
        yield* notifier.shown(2);
        expect(notifier.notices).toEqual([
          {
            messages: [
              { title: "Creating", progress: "indeterminate" },
              "Created Paper",
            ],
            duration: 0,
            hidden: false,
          },
        ]);
        yield* Scope.close(scope, Exit.void);
        expect(notifier.notices[0]?.hidden).toBe(true);
      }),
  );

  it.effect("shows no success message for an interrupted task", () =>
    Effect.gen(function* () {
      const notifier = yield* observedNotifier();
      const fiber = yield* withProgress(Effect.never, {
        ...copy,
        success: "Created",
      }).pipe(Effect.provide(notifier.layer), Effect.forkChild);
      yield* notifier.armed("200 millis");
      yield* TestClock.adjust("200 millis");
      yield* notifier.shown(1);
      expect(notifier.notices).toEqual([
        {
          messages: [{ title: "Creating", progress: "indeterminate" }],
          duration: 0,
          hidden: false,
        },
      ]);

      yield* Fiber.interrupt(fiber);
      yield* TestClock.adjust("2 seconds");
      yield* notifier.released;

      expect(notifier.notices).toEqual([
        {
          messages: [{ title: "Creating", progress: "indeterminate" }],
          duration: 0,
          hidden: true,
        },
      ]);
    }),
  );

  it.effect("shows only the result for a task done within 200 ms", () =>
    Effect.gen(function* () {
      const notifier = yield* observedNotifier();
      const context = yield* Layer.build(notifier.layer);
      yield* withProgress(Effect.succeed("Paper"), copy).pipe(
        Effect.provideContext(context),
      );
      yield* TestClock.adjust("200 millis");
      yield* notifier.shown(1);

      expect(notifier.notices).toEqual([
        { messages: ["Created Paper"], duration: 0, hidden: false },
      ]);
    }),
  );

  it.effect("hides the success message after 2 seconds", () =>
    Effect.gen(function* () {
      const notifier = yield* observedNotifier();
      const context = yield* Layer.build(notifier.layer);
      yield* withProgress(Effect.succeed("Paper"), copy).pipe(
        Effect.provideContext(context),
      );
      yield* notifier.armed("2 seconds");

      yield* TestClock.adjust("1999 millis");
      expect(notifier.notices[0]?.hidden).toBe(false);
      yield* TestClock.adjust("1 millis");
      expect(notifier.notices[0]?.hidden).toBe(true);
    }),
  );

  it.effect("shows no error message for a task the user cancels", () =>
    Effect.gen(function* () {
      const notifier = yield* observedNotifier();
      const context = yield* Layer.build(notifier.layer);
      const fiber = yield* withProgress(
        Effect.sleep("1 second").pipe(
          Effect.andThen(Effect.fail(UserCancelled.make())),
        ),
        copy,
      ).pipe(Effect.provideContext(context), Effect.forkChild);
      yield* notifier.armed("1 second");
      yield* TestClock.adjust("1 second");
      const exit = yield* Fiber.await(fiber);
      expect(Exit.findErrorOption(exit)).toEqual(
        Option.some(UserCancelled.make()),
      );
      yield* notifier.released;

      expect(notifier.notices).toEqual([
        {
          messages: [{ title: "Creating", progress: "indeterminate" }],
          duration: 0,
          hidden: true,
        },
      ]);
    }),
  );

  it.effect("shows the error message for 4 seconds", () =>
    Effect.gen(function* () {
      const notifier = yield* observedNotifier();
      const context = yield* Layer.build(notifier.layer);
      yield* withProgress(Effect.fail("disk full"), copy).pipe(
        Effect.provideContext(context),
        Effect.ignore,
      );
      yield* notifier.armed("4 seconds");

      expect(notifier.notices).toEqual([
        { messages: ["Failed"], duration: 0, hidden: false },
      ]);
      yield* TestClock.adjust("3999 millis");
      expect(notifier.notices[0]?.hidden).toBe(false);
      yield* TestClock.adjust("1 millis");
      expect(notifier.notices[0]?.hidden).toBe(true);
    }),
  );
});
