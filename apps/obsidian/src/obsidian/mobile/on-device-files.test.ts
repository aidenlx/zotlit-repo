import { expect, it } from "@effect/vitest";
import { Effect, Queue, Stream, SubscriptionRef } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";

import type { KeepOnDeviceShape, KeepStatus } from "./keep-on-device.ts";
import { onDeviceFiles } from "./on-device-files.ts";
import { makeOpens } from "./open-progress.ts";

const NOT_KEPT: KeepStatus = { kept: false };

const keepOf = Effect.fnUntraced(function* () {
  const state = yield* SubscriptionRef.make<ReadonlyMap<string, KeepStatus>>(
    new Map(),
  );
  const set = (itemKey: string, status: KeepStatus) =>
    SubscriptionRef.update(state, (current) =>
      new Map(current).set(itemKey, status),
    );
  const keep: KeepOnDeviceShape = {
    status: (itemKey) =>
      Effect.map(
        SubscriptionRef.get(state),
        (current) => current.get(itemKey) ?? NOT_KEPT,
      ),
    keep: (itemKey) => set(itemKey, { kept: true, download: null }),
    release: (itemKey) => set(itemKey, NOT_KEPT),
    fill: Effect.void,
    changes: SubscriptionRef.changes(state).pipe(Stream.as(undefined)),
  };
  return { keep, set };
});

const running = (done: number, total: number): KeepStatus => ({
  kept: true,
  download: { state: "running", done, total },
});

const wakes = Effect.fnUntraced(function* (
  files: OnDeviceFiles,
  itemKey: string,
) {
  const woken = yield* Queue.unbounded<void>();
  let count = 0;
  const leave = files.subscribe(itemKey, () => {
    count++;
    Queue.offerUnsafe(woken, undefined);
  });
  return {
    woken,
    leave,
    count: () => count,
  };
});

it.effect(
  "tells the state of an item's files on the device in the words of its Keep notice",
  () =>
    Effect.gen(function* () {
      const { keep, set } = yield* keepOf();
      const files = yield* onDeviceFiles(
        keep,
        makeOpens(() => 0),
      );
      const states = [];
      for (const status of [
        NOT_KEPT,
        running(0, 40),
        running(16, 40),
        { kept: true, download: null },
        { kept: true, download: { state: "done", files: 1 } },
        { kept: true, download: { state: "cancelled" } },
        { kept: true, download: { state: "failed", reason: "signed-out" } },
      ] satisfies KeepStatus[]) {
        yield* set("PRNT2345", status);
        states.push(files.get("PRNT2345"));
      }
      expect(states).toEqual([
        null,
        { kind: "fetching", percent: null },
        { kind: "fetching", percent: 40 },
        { kind: "kept" },
        { kind: "kept" },
        { kind: "kept" },
        { kind: "failed", reason: m.keep_stop_signed_out() },
      ]);
      expect(files.get("not a key")).toBeNull();
    }),
);

it.effect("wakes the rows of an item whose state changed, and no other", () =>
  Effect.gen(function* () {
    const { keep, set } = yield* keepOf();
    const files = yield* onDeviceFiles(
      keep,
      makeOpens(() => 0),
    );
    const first = yield* wakes(files, "PRNT2345");
    const second = yield* wakes(files, "SCND2345g118");
    const before = files.get("SCND2345g118");

    yield* set("PRNT2345", running(160, 400));
    yield* Queue.take(first.woken);
    const fetching = files.get("PRNT2345");
    yield* set("PRNT2345", running(161, 400));
    yield* set("SCND2345g118", { kept: true, download: null });
    yield* Queue.take(second.woken);

    expect({
      fetching,
      same: files.get("PRNT2345") === fetching,
      kept: files.get("SCND2345g118"),
      before,
      wakes: [first.count(), second.count()],
    }).toEqual({
      fetching: { kind: "fetching", percent: 40 },
      same: true,
      kept: { kind: "kept" },
      before: null,
      wakes: [1, 1],
    });
  }),
);

it.effect(
  "stops waking a row that left, and reads the state of an item with no row at the ask",
  () =>
    Effect.gen(function* () {
      const { keep, set } = yield* keepOf();
      const files = yield* onDeviceFiles(
        keep,
        makeOpens(() => 0),
      );
      const left = yield* wakes(files, "PRNT2345");
      const other = yield* wakes(files, "SCND2345");
      left.leave();

      yield* set("PRNT2345", { kept: true, download: null });
      yield* set("SCND2345", { kept: true, download: null });
      yield* Queue.take(other.woken);

      expect({
        wakes: left.count(),
        state: files.get("PRNT2345"),
      }).toEqual({ wakes: 0, state: { kind: "kept" } });
    }),
);

it.effect(
  "shows no open on a paper whose file the device holds: a kept paper keeps its mark from the tap on, and an open read from the device shows none",
  () =>
    Effect.gen(function* () {
      const { keep, set } = yield* keepOf();
      const opens = makeOpens(() => 0);
      const files = yield* onDeviceFiles(keep, opens);
      yield* set("PRNT2345", { kept: true, download: null });
      yield* wakes(files, "PRNT2345");
      yield* wakes(files, "SCND2345");
      const kept = opens.begin(
        { itemKey: "PRNT2345", attachmentKey: null },
        "item",
      );
      const atTap = files.get("PRNT2345");
      opens.step(kept, { kind: "on-device" });
      const cached = opens.begin(
        { itemKey: "SCND2345", attachmentKey: null },
        "item",
      );
      const asked = files.get("SCND2345");
      opens.step(cached, { kind: "on-device" });
      expect({
        atTap,
        reading: files.get("PRNT2345"),
        asked,
        fromDevice: files.get("SCND2345"),
      }).toEqual({
        atTap: { kind: "kept" },
        reading: { kind: "kept" },
        asked: { kind: "opening", received: 0, total: null },
        fromDevice: null,
      });
    }),
);
