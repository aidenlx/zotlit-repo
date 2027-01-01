import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  releaseApp,
  releaseOf,
} from "@zotlit/library-view/__fixtures__/release.ts";

import { settingsRuntimeOf } from "./__fixtures__/settings.ts";

const VERSION = "2.3.0";

function vaultWith(saved: unknown) {
  let data = saved;
  const settings = () =>
    settingsRuntimeOf({
      plugin: {
        loadData: async () => data,
        saveData: async (value) => {
          data = value;
        },
      },
    });
  return {
    startWithNoPack: Effect.fnUntraced(function* () {
      const { close } = yield* settings();
      yield* Effect.promise(() => close());
    }),
    startWithPack: Effect.fnUntraced(function* () {
      const { settings: stored, bridge, close } = yield* settings();
      const vault = releaseApp([]);
      let welcomes = 0;
      const { release } = yield* releaseOf({
        app: vault.app,
        layoutReady: () => vault.layoutReady(),
        version: VERSION,
        origin: yield* stored.hydrationOrigin,
        current: () => bridge.runSync(stored.current),
        update: (patch) => bridge.runSync(stored.update(patch)),
        openFirstScreen: () => {
          welcomes++;
        },
      });
      vault.layoutReady();
      yield* release.checked;
      const current = yield* stored.current;
      yield* Effect.promise(() => close());
      return {
        welcomes,
        migration: current["release.migration-pending"],
        update: current["release.update-pending"],
      };
    }, Effect.scoped),
  };
}

it.effect.each([
  {
    vault: "ZotLit v1",
    saved: { literatureNoteFolder: "Reading" },
    first: { welcomes: 1, migration: true, update: false },
  },
  {
    vault: "no ZotLit before",
    saved: null,
    first: { welcomes: 1, migration: false, update: false },
  },
  {
    vault: "ZotLit 2.2",
    saved: { __VERSION__: 10, "release.previous-version": "2.2.0" },
    first: { welcomes: 1, migration: false, update: true },
  },
  {
    vault: "a ZotLit 2.0 that recorded no version",
    saved: { __VERSION__: 1 },
    first: { welcomes: 0, migration: false, update: false },
  },
])(
  "a vault with $vault gets its first screen on the first start with the pack, once",
  ({ saved, first }) =>
    Effect.gen(function* () {
      const vault = vaultWith(saved);
      yield* vault.startWithNoPack();
      yield* vault.startWithNoPack();
      const installed = yield* vault.startWithPack();
      expect(installed).toEqual(first);
      const next = yield* vault.startWithPack();
      expect(next.welcomes).toBe(0);
    }),
);
