import type { PackName } from "#core/managed-binary/resource-pack.ts";
// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, describe, vi } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { packNotice } from "./pack-notice.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const session = Effect.fnUntraced(function* (
  storage: MemoryDeviceStorage,
  statuses: readonly (PackBinaryStatus | null)[],
  pack: PackName = "core",
) {
  const notifier = testNotifier();
  yield* Effect.forEach(statuses, (status) => packNotice(pack, status), {
    concurrency: 1,
  }).pipe(
    Effect.provide([
      notifier.layer,
      layerDeviceStorageFrom(storage),
      testPluginHost({ manifest: { id: "zotlit" } }).layer,
    ]),
  );
  return notifier.notices.map(({ messages }) => noticeContentOf(messages[0]));
}, Effect.scoped);

describe("the notice of a pack", () => {
  it.effect("shows once per vault for each state of the pack", () =>
    Effect.gen(function* () {
      const storage = new MemoryDeviceStorage();

      const first = yield* session(storage, [
        { kind: "pack-absent" },
        { kind: "pack-absent" },
        { kind: "pack-damaged" },
      ]);
      const later = yield* session(storage, [
        { kind: "pack-absent" },
        { kind: "pack-damaged" },
        { kind: "pack-outdated" },
        { kind: "plugin-outdated" },
        { kind: "plugin-outdated" },
      ]);

      expect([first.length, later.length]).toEqual([2, 2]);
      expect(storage.loadLocalStorage("zotlit-resource-pack-notices")).toEqual([
        "pack-absent",
        "pack-damaged",
        "pack-outdated",
        "plugin-outdated",
      ]);
    }),
  );

  it.effect(
    "stays silent for a binary that is ready, unread, or did not start",
    () =>
      Effect.gen(function* () {
        const storage = new MemoryDeviceStorage();

        const notices = yield* session(storage, [
          null,
          { kind: "ready", version: "1.2.0" },
          { kind: "failed", detail: "Not a wasm module" },
        ]);

        expect(notices).toEqual([]);
        expect(storage.loadLocalStorage(PACKS.core.noticeKey)).toBeNull();
      }),
  );

  it.effect("keeps the record of each pack apart", () =>
    Effect.gen(function* () {
      const storage = new MemoryDeviceStorage();

      const core = yield* session(storage, [{ kind: "pack-absent" }], "core");
      const pandoc = yield* session(
        storage,
        [{ kind: "pack-absent" }, { kind: "pack-absent" }],
        "pandoc",
      );

      expect([core.length, pandoc.length]).toEqual([1, 1]);
      expect([
        storage.loadLocalStorage(PACKS.core.noticeKey),
        storage.loadLocalStorage(PACKS.pandoc.noticeKey),
      ]).toEqual([["pack-absent"], ["pack-absent"]]);
    }),
  );

  it.effect.each([
    ["core", "pack-absent", "obsidian://show-plugin?id=zotlit-resources"],
    ["core", "plugin-outdated", "obsidian://show-plugin?id=zotlit"],
    ["pandoc", "pack-absent", "obsidian://show-plugin?id=zotlit-pandoc"],
    ["pandoc", "pack-outdated", "obsidian://show-plugin?id=zotlit-pandoc"],
    ["pandoc", "plugin-outdated", "obsidian://show-plugin?id=zotlit"],
  ] as const)(
    "for the %s pack, opens the page of the plugin that mends %s",
    ([pack, kind, page]) =>
      Effect.gen(function* () {
        const open = vi.spyOn(window, "open").mockReturnValue(null);

        const [notice] = yield* session(
          new MemoryDeviceStorage(),
          [{ kind }],
          pack,
        );
        const action = notice?.actions?.[0];

        action?.run();
        expect(open.mock.calls).toEqual([[page]]);
      }),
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

        const notices = yield* session(storage, [{ kind: "pack-absent" }]);

        expect(notices).toEqual([]);
        expect(
          logs.records.map(({ level, rawMessage }) => ({ level, rawMessage })),
        ).toEqual([
          {
            level: "warning",
            rawMessage: "Could not show the pack notice",
          },
        ]);
      }).pipe(Effect.scoped),
  );
});
