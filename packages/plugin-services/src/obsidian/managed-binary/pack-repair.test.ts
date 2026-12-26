// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect, Stream, SubscriptionRef } from "effect";
import { onTestFinished, vi } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { PackInstallState } from "./pack-install.ts";
import { makePackRepair } from "./pack-repair.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

const repairOn = Effect.fnUntraced(function* (
  storage: MemoryDeviceStorage,
  installs: boolean = true,
) {
  const notifier = testNotifier();
  let runs = 0;
  const repair = yield* makePackRepair(
    {
      state: yield* SubscriptionRef.make<PackInstallState>("idle"),
      run: Effect.sync(() => {
        runs += 1;
        return installs;
      }),
    },
    Stream.never,
  ).pipe(
    Effect.provide([
      notifier.layer,
      layerDeviceStorageFrom(storage),
      testPluginHost({ manifest: { id: "zotlit" } }).layer,
    ]),
  );
  return {
    repair,
    runs: () => runs,
    notices: () =>
      notifier.notices.map(({ messages }) => noticeContentOf(messages[0])),
  };
});

const showEach = Effect.fnUntraced(function* (
  storage: MemoryDeviceStorage,
  kinds: readonly Exclude<PackBinaryRefusal["kind"], "failed">[],
) {
  const { repair, notices } = yield* repairOn(storage);
  yield* Effect.forEach(kinds, (kind) => repair.showProblem({ kind }), {
    concurrency: 1,
  });
  return { notices: notices() };
}, Effect.scoped);

it.effect("shows its notice one time on this device for each problem", () =>
  Effect.gen(function* () {
    const storage = new MemoryDeviceStorage();

    const first = yield* showEach(storage, [
      "pack-absent",
      "pack-absent",
      "pack-damaged",
    ]);
    const later = yield* showEach(storage, [
      "pack-absent",
      "pack-damaged",
      "pack-outdated",
      "plugin-outdated",
      "plugin-outdated",
    ]);

    expect([first.notices.length, later.notices.length]).toEqual([2, 2]);
    expect(storage.loadLocalStorage(PACKS.pandoc.noticeKey)).toEqual([
      "pack-absent",
      "pack-damaged",
      "pack-outdated",
      "plugin-outdated",
    ]);
  }),
);

it.effect("stays silent for an engine that did not start", () =>
  Effect.gen(function* () {
    const { repair, notices } = yield* repairOn(new MemoryDeviceStorage());
    yield* repair.showProblem({ kind: "failed", detail: "Not a wasm module" });
    expect(notices()).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "installs the pack where an install repairs it, and opens the page of ZotLit for a newer pack",
  () =>
    Effect.gen(function* () {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      onTestFinished(() => open.mockRestore());
      const { repair, runs, notices } = yield* repairOn(
        new MemoryDeviceStorage(),
      );
      const kinds = [
        "pack-absent",
        "pack-outdated",
        "pack-damaged",
        "plugin-outdated",
      ] as const;
      yield* Effect.forEach(kinds, (kind) => repair.showProblem({ kind }), {
        concurrency: 1,
      });

      for (const notice of notices()) notice?.actions?.[0]?.run();
      yield* Effect.yieldNow;

      expect(runs()).toBe(3);
      expect(open.mock.calls).toEqual([["obsidian://show-plugin?id=zotlit"]]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  [true, 0],
  [false, 1],
] as const)(
  "after an install that ends with %s, shows %i notices to try again",
  ([installs, count]) =>
    Effect.gen(function* () {
      const { repair, notices } = yield* repairOn(
        new MemoryDeviceStorage(),
        installs,
      );
      yield* repair.install;
      expect(notices()).toHaveLength(count);
    }).pipe(Effect.scoped),
);

it.effect(
  "logs a warning when the device refuses the record, and shows no notice",
  () =>
    Effect.gen(function* () {
      const logs = yield* Effect.acquireRelease(
        Effect.sync(() => captureLogRecords()),
        (captured) => Effect.sync(captured.release),
      );
      const storage = new MemoryDeviceStorage();
      storage.saveLocalStorage = () => {
        throw new Error("The quota is exceeded");
      };

      const { notices } = yield* showEach(storage, ["pack-absent"]);

      expect(notices).toEqual([]);
      expect(
        logs.records.map(({ level, rawMessage }) => ({ level, rawMessage })),
      ).toEqual([
        { level: "warning", rawMessage: "Could not show the pack notice" },
      ]);
    }).pipe(Effect.scoped),
);
