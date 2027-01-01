import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope, Stream } from "effect";
import { describe, expect } from "vitest";

import { PACK_COMPAT } from "@zotlit/resource-pack/format.ts";

import type { PackDevicePorts } from "./__fixtures__/managed-binary.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "./__fixtures__/managed-binary.ts";
import { makePackEntry } from "./pack-entry.ts";

const BYTES = new Uint8Array(new TextEncoder().encode("entry bytes"));
const PINS = await acceptedPins({ "test-entry": BYTES });
const GOOD = await packFile({ "test-entry": BYTES });
const OUTDATED = await packFile({ "test-entry": BYTES }, PACK_COMPAT - 1);

const entryOf = (pandoc: PackDevicePorts) =>
  makePackEntry({
    name: "test-entry",
    label: "test entry",
    logCategory: ["managed-binary"],
    onPackChange: Effect.void,
  }).pipe(Effect.provide(layerPackDevice({ pandoc })));

describe("an entry of a pack", () => {
  it.effect("reads the pack that Obsidian installs during a refused read", () =>
    Effect.gen(function* () {
      const device = packDevice(OUTDATED, "1.0.0", PINS);
      let replaced = false;
      const entry = yield* entryOf({
        ...device,
        open: (path) => async (offset, length) => {
          const bytes = await device.open(path)(offset, length);
          if (!replaced) {
            replaced = true;
            device.put(GOOD, "1.1.0");
            device.announce();
          }
          return bytes;
        },
      });

      const refused = yield* Effect.flip(entry.read);
      expect(refused.status).toEqual({ kind: "pack-outdated" });
      const next = yield* Stream.runHead(
        Stream.filter(entry.changes, ({ kind }) => kind === "ready"),
      );
      expect(next).toMatchObject({ value: { version: "1.1.0" } });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the state of a removed pack when a start from its bytes ends later",
    () =>
      Effect.gen(function* () {
        const device = packDevice(GOOD, "1.0.0", PINS);
        const entry = yield* entryOf(device);
        const started = yield* Deferred.make<void>();
        const ready = yield* entry.read;
        const starting = yield* Effect.forkChild(
          entry.start(ready, Deferred.await(started)),
          { startImmediately: true },
        );

        device.put(null);
        device.announce();
        yield* Stream.runHead(
          Stream.filter(entry.changes, ({ kind }) => kind === "pack-absent"),
        );
        yield* Deferred.succeed(started, undefined);
        yield* Fiber.join(starting);

        const current = yield* entry.current;
        expect(current).toEqual({ kind: "pack-absent" });
      }).pipe(Effect.scoped),
  );

  it.effect("closes with its layer, and gives no entry after that", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const entry = yield* Scope.provide(
        entryOf(packDevice(GOOD, "1.0.0", PINS)),
        scope,
      );
      yield* entry.read;
      yield* Scope.close(scope, Exit.void);

      const state = yield* entry.state;
      expect(state).toEqual({ state: "closed" });
      const read = yield* Effect.exit(entry.read);
      expect(Exit.hasInterrupts(read)).toBe(true);
    }),
  );
});
