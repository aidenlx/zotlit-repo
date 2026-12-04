import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Schema, Stream } from "effect";

import { paintEach } from "./effect-tab.ts";

import { recordingRuns } from "#__fixtures__/setting-tab-harness.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

class DiskFull extends Schema.TaggedError<
  DiskFull,
  { readonly brand: unique symbol }
>()("DiskFull", { message: Schema.String }) {}

it.effect(
  "shows a failed handler as a notice under its label and still settles",
  () =>
    Effect.gen(function* () {
      const { tab, notices } = yield* scopedSettingTab();
      yield* Effect.promise(() =>
        tab.run(
          Effect.fail(DiskFull.make({ message: "disk full" })),
          "Cannot save",
        ),
      );
      expect(notices.map((notice) => notice.messages[0])).toEqual([
        "Cannot save: disk full",
      ]);
    }),
);

it.effect(
  "only logs what reaches it from a handler that reports its own outcome",
  () =>
    Effect.gen(function* () {
      const { tab, notices } = yield* scopedSettingTab();
      yield* Effect.promise(() =>
        tab.run(Effect.fail(DiskFull.make({ message: "disk full" }))),
      );
      expect(notices).toEqual([]);
    }),
);

it.effect("ends an interrupted handler without a notice", () =>
  Effect.gen(function* () {
    const { tab, notices } = yield* scopedSettingTab();
    yield* Effect.promise(() => tab.run(Effect.interrupt, "Cannot save"));
    expect(notices).toEqual([]);
  }),
);

it.effect("closes a live row's Scope when its cleanup runs", () =>
  Effect.gen(function* () {
    const { tab } = yield* scopedSettingTab();
    const started = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    const cleanup = tab.mount(
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));
        yield* Deferred.succeed(started, undefined);
        return yield* Effect.never;
      }),
    );
    yield* Deferred.await(started);
    cleanup();
    yield* Deferred.await(closed);
  }),
);

it.effect("signals each paint of a mounted row", () =>
  Effect.gen(function* () {
    const { tab, painted } = yield* scopedSettingTab();
    const seen: number[] = [];
    const gate = yield* Deferred.make<void>();
    tab.mount(
      paintEach(
        Stream.concat(
          Stream.make(1),
          Stream.fromEffect(Effect.as(Deferred.await(gate), 2)),
        ),
        (value) => seen.push(value),
      ),
    );
    yield* painted((paints) => expect(paints).toBe(1));
    expect(seen).toEqual([1]);
    yield* Deferred.succeed(gate, undefined);
    yield* painted((paints) => expect(paints).toBe(2));
    expect(seen).toEqual([1, 2]);
  }),
);

it.effect("signals each ended run of a recorded tab", () =>
  Effect.gen(function* () {
    const { tab, runs, ran } = recordingRuns((yield* scopedSettingTab()).tab);
    const gate = yield* Deferred.make<void>();
    void tab.run(Deferred.await(gate));
    expect(runs).toEqual([]);
    yield* Deferred.succeed(gate, undefined);
    yield* ran(1);
    expect(runs.map((run) => run.exit._tag)).toEqual(["Success"]);
  }),
);
