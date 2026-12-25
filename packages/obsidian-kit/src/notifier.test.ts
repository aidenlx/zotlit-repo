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
import { noticeText } from "./notice.ts";
import type { NoticeMessage } from "./notifier.ts";
import {
  noticeFibers,
  Notifier,
  reportOutcome,
  withOutcome,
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

describe("a message with a button", () => {
  const withButton = (title: string) => ({
    title,
    actions: [{ label: "Get help", run: () => {} }],
  });
  const copy = {
    loading: "Creating",
    success: () => withButton("Created"),
    error: () => withButton("Failed"),
  };
  type Task = Effect.Effect<string, string>;

  it.effect.each([
    { path: "reportOutcome", run: (task: Task) => reportOutcome(task, copy) },
    { path: "withOutcome", run: (task: Task) => withOutcome(task, copy) },
    { path: "withProgress", run: (task: Task) => withProgress(task, copy) },
  ])("stays open until it is closed, through $path", ({ run }) =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const context = yield* Layer.build(notifier.layer);
      for (const task of [Effect.fail("disk full"), Effect.succeed("Paper")])
        yield* Effect.exit(run(task)).pipe(Effect.provideContext(context));
      yield* TestClock.adjust("1 minute");
      expect(
        notifier.notices.map(({ messages, duration, hidden }) => ({
          title: messages.map(noticeText),
          duration,
          hidden,
        })),
      ).toEqual([
        { title: ["Failed"], duration: 0, hidden: false },
        { title: ["Created"], duration: 0, hidden: false },
      ]);
    }),
  );
});

describe("reportOutcome", () => {
  const copy = {
    success: (result: string) =>
      result === "" ? undefined : `Done: ${result}`,
    error: (error: unknown) => `Failed: ${String(error)}`,
  };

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
