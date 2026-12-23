import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import {
  DeviceStorage,
  layerDeviceStorageFrom,
} from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { RemovalSteps } from "./consent.ts";
import {
  CONSENTED_ACCOUNT_KEY,
  makeConsent,
  PENDING_REMOVAL_KEY,
} from "./consent.ts";

const A = 42;
const B = 99;

it.effect(
  "records the first account only once, and none during a removal",
  () =>
    Effect.gen(function* () {
      const device = new MemoryDeviceStorage();
      const consent = yield* Effect.map(DeviceStorage, (storage) =>
        makeConsent(storage),
      ).pipe(Effect.provide(layerDeviceStorageFrom(device)));
      yield* consent.grantFirst(A, false);
      yield* consent.grantFirst(B, false);
      const current = yield* consent.current;
      expect(current).toBe(A);
      device.saveLocalStorage(CONSENTED_ACCOUNT_KEY, null);
      device.saveLocalStorage(PENDING_REMOVAL_KEY, true);
      yield* consent.grantFirst(B, false);
      const duringRemoval = yield* consent.current;
      expect(duringRemoval).toBeNull();
    }),
);

const consentOver = (device: MemoryDeviceStorage) =>
  Effect.map(DeviceStorage, (storage) => makeConsent(storage)).pipe(
    Effect.provide(layerDeviceStorageFrom(device)),
  );

const recordedSteps = (replica: "removed" | "fails") => {
  const steps: string[] = [];
  const removal: RemovalSteps = {
    forgetKey: Effect.sync(() => steps.push("forgetKey")),
    deleteReplica:
      replica === "removed"
        ? Effect.sync(() => steps.push("deleteReplica"))
        : Effect.andThen(
            Effect.sync(() => steps.push("deleteReplica")),
            Effect.fail(DbUnavailable.make({ message: "the folder is busy" })),
          ),
  };
  return { steps, removal };
};

it.effect.each([
  ["a new request", "remove", null, ["forgetKey", "deleteReplica"]],
  [
    "a new request after an unfinished one",
    "remove",
    "replica",
    ["forgetKey", "deleteReplica"],
  ],
  [
    "the retry of a record written before stages",
    "finishRemoval",
    true,
    ["forgetKey", "deleteReplica"],
  ],
  [
    "the retry of a removal with only the replica left",
    "finishRemoval",
    "replica",
    ["deleteReplica"],
  ],
  ["a retry with no removal recorded", "finishRemoval", null, []],
] as const)("runs the steps that %s needs", ([, run, recorded, expected]) =>
  Effect.gen(function* () {
    const device = new MemoryDeviceStorage();
    device.saveLocalStorage(PENDING_REMOVAL_KEY, recorded);
    const consent = yield* consentOver(device);
    const { steps, removal } = recordedSteps("removed");
    yield* consent[run](removal);
    expect(steps).toEqual(expected);
    expect(device.loadLocalStorage(PENDING_REMOVAL_KEY)).toBeNull();
  }),
);

it.effect(
  "records that only the replica is left when the replica step fails after the key and the account are cleared",
  () =>
    Effect.gen(function* () {
      const device = new MemoryDeviceStorage();
      device.saveLocalStorage(CONSENTED_ACCOUNT_KEY, A);
      const consent = yield* consentOver(device);
      const { steps, removal } = recordedSteps("fails");
      yield* Effect.flip(consent.remove(removal));
      expect(steps).toEqual(["forgetKey", "deleteReplica"]);
      const current = yield* consent.current;
      expect(current).toBeNull();
      const removalPending = yield* consent.removalPending;
      expect(removalPending).toBe(true);
      expect(device.loadLocalStorage(PENDING_REMOVAL_KEY)).toBe("replica");
    }),
);
