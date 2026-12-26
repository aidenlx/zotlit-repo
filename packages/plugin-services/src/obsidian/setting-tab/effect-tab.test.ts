import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Schema, Stream } from "effect";
import { expectTypeOf } from "vitest";

import type { SettingTabEnv, SettingTabShape } from "./effect-tab.ts";
import { paintEach } from "./effect-tab.ts";

import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";
import { AttachmentImport } from "#desktop/attachment-import/service.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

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

it("types a synchronous read so that it cannot name a service that loads after the start", () => {
  type SyncRead = Parameters<SettingTabShape["sync"]>[0];
  const settings = PluginSettings.use((service) => service.current);
  const folders = AttachmentImport.use((service) => service.outcome);
  expectTypeOf(settings).toExtend<SyncRead>();
  expectTypeOf(folders).toExtend<
    Effect.Effect<unknown, never, SettingTabEnv>
  >();
  expectTypeOf(folders).not.toExtend<SyncRead>();
});
