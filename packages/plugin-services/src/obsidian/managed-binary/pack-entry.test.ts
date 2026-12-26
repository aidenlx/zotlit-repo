import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Queue, Scope, Stream } from "effect";
import { describe, expect } from "vitest";

import { PACK_COMPAT } from "@zotlit/resource-pack/format.ts";

import type { PackDevicePorts } from "./__fixtures__.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "./__fixtures__.ts";
import type { PackEntrySpec } from "./pack-entry.ts";
import { makePackEntry } from "./pack-entry.ts";

const BYTES = new Uint8Array(new TextEncoder().encode("entry bytes"));
const PINS = await acceptedPins({ "test-entry": BYTES });
const GOOD = await packFile({ "test-entry": BYTES });
const OUTDATED = await packFile({ "test-entry": BYTES }, PACK_COMPAT - 1);

const entryOf = (core: PackDevicePorts, spec: Partial<PackEntrySpec> = {}) =>
  makePackEntry({
    pack: "core",
    source: "test-entry",
    label: "test entry",
    ...spec,
  }).pipe(Effect.provide(layerPackDevice({ core })));

describe("an entry of a pack", () => {
  it.effect.each([true, false])(
    "gives the entry of a pack that Obsidian installs during a refused read (watched: %s)",
    (watched) =>
      Effect.gen(function* () {
        const device = packDevice(OUTDATED, "1.0.0", PINS);
        let replaced = false;
        const entry = yield* entryOf(
          {
            ...device,
            open: (url) => async (offset, length) => {
              const bytes = await device.open(url)(offset, length);
              if (!replaced) {
                replaced = true;
                device.install(GOOD, "1.1.0");
                device.announce();
              }
              return bytes;
            },
          },
          { watched },
        );
        const refusals: string[] = [];

        const ready = yield* entry.whenReady(({ kind }) =>
          Effect.sync(() => void refusals.push(kind)),
        );

        expect(refusals).toEqual(["pack-outdated"]);
        expect(ready).toMatchObject({ bytes: BYTES, version: "1.1.0" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reads no byte of a new pack until a caller asks, when no view shows the status",
    () =>
      Effect.gen(function* () {
        const device = packDevice(GOOD, "1.0.0", PINS);
        let opened = 0;
        const entry = yield* entryOf({
          ...device,
          open: (url) => {
            opened++;
            return device.open(url);
          },
        });
        yield* entry.read;
        const known = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(entry.states, 2)),
          { startImmediately: true },
        );
        device.install(GOOD, "1.1.0");
        device.announce();

        const states = yield* Fiber.join(known);
        expect(states.map(({ state }) => state)).toEqual(["ready", "unread"]);
        expect(opened).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "tells each refusal to the caller that waits, and gives the entry of the pack that is accepted",
    () =>
      Effect.gen(function* () {
        const device = packDevice(null, "1.0.0", PINS);
        const entry = yield* entryOf(device);
        const refusals = yield* Queue.unbounded<string>();
        const refusal = Queue.take(refusals);
        const waiting = yield* Effect.forkChild(
          entry.whenReady(({ kind }) => Queue.offer(refusals, kind)),
          { startImmediately: true },
        );

        const first = yield* refusal;
        expect(first).toBe("pack-absent");
        device.install(OUTDATED, "1.0.0");
        device.announce();
        const second = yield* refusal;
        expect(second).toBe("pack-outdated");
        device.install(GOOD, "1.1.0");
        device.announce();

        const ready = yield* Fiber.join(waiting);
        expect(ready).toMatchObject({ bytes: BYTES, version: "1.1.0" });
        const left = yield* Queue.size(refusals);
        expect(left).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the notice to a caller that asks for the entry, and not when the pack changes",
    () =>
      Effect.gen(function* () {
        const device = packDevice(null, "1.0.0", PINS);
        const notices: string[] = [];
        const entry = yield* entryOf(
          {
            ...device,
            notice: ({ kind }) => Effect.sync(() => void notices.push(kind)),
          },
          { noticeOnRefusal: true, watched: true },
        );

        yield* Effect.flip(entry.read);
        expect(notices).toEqual(["pack-absent"]);

        device.install(OUTDATED);
        device.announce();
        yield* Stream.runHead(
          Stream.filter(entry.changes, ({ kind }) => kind === "pack-outdated"),
        );
        expect(notices).toEqual(["pack-absent"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the state of a removed pack when a start from its bytes ends later",
    () =>
      Effect.gen(function* () {
        const device = packDevice(GOOD, "1.0.0", PINS);
        const entry = yield* entryOf(device, { watched: true });
        const started = yield* Deferred.make<void>();
        const ready = yield* entry.read;
        const starting = yield* Effect.forkChild(
          entry.start(ready, Deferred.await(started)),
          { startImmediately: true },
        );

        device.install(null);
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
