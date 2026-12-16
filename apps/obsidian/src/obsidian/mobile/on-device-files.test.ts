import { expect, it } from "@effect/vitest";
import { Effect, Queue, Stream, SubscriptionRef } from "effect";

import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";

import type { ItemFiles } from "./item-files.ts";
import { CLOUD, itemLook, KEPT } from "./item-files.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import { onDeviceFiles } from "./on-device-files.ts";
import { makeOpens } from "./open-progress.ts";

const keepOf = Effect.fnUntraced(function* () {
  const state = yield* SubscriptionRef.make<ReadonlyMap<string, ItemFiles>>(
    new Map(),
  );
  const set = (itemKey: string, files: ItemFiles) =>
    SubscriptionRef.update(state, (current) =>
      new Map(current).set(itemKey, files),
    );
  const keep: KeepOnDeviceShape = {
    watch: (itemKey) =>
      Effect.map(
        SubscriptionRef.get(state),
        (current) => current.get(itemKey) ?? CLOUD,
      ),
    send: () => Effect.void,
    fill: Effect.void,
    changes: SubscriptionRef.changes(state).pipe(Stream.as(undefined)),
  };
  return { keep, set };
});

const running = (done: number, total: number): ItemFiles => ({
  kind: "downloading",
  kept: true,
  files: new Map([["ATTA2345", { state: "running", done, total }]]),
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

it.effect("gives each row the mark of its item's state", () =>
  Effect.gen(function* () {
    const { keep, set } = yield* keepOf();
    const files = yield* onDeviceFiles(
      keep,
      makeOpens(() => 0),
    );
    const states: ItemFiles[] = [
      CLOUD,
      running(16, 40),
      { kind: "downloaded" },
      KEPT,
      { kind: "stopped", kept: true, reason: "signed-out", held: "none" },
    ];
    const marks = [];
    for (const state of states) {
      yield* set("PRNT2345", state);
      marks.push(files.get("PRNT2345"));
    }
    expect(marks).toEqual(states.map((state) => itemLook(state).mark));
    expect(files.get("not a key")).toBeNull();
  }),
);

it.effect("wakes the rows of an item whose mark changed, and no other", () =>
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
    const downloading = files.get("PRNT2345");
    yield* set("PRNT2345", running(161, 400));
    yield* set("SCND2345g118", KEPT);
    yield* Queue.take(second.woken);

    expect({
      downloading: downloading?.kind,
      same: files.get("PRNT2345") === downloading,
      kept: files.get("SCND2345g118")?.kind,
      before,
      wakes: [first.count(), second.count()],
    }).toEqual({
      downloading: "downloading",
      same: true,
      kept: "kept",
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

      yield* set("PRNT2345", KEPT);
      yield* set("SCND2345", KEPT);
      yield* Queue.take(other.woken);

      expect({
        wakes: left.count(),
        state: files.get("PRNT2345")?.kind,
      }).toEqual({ wakes: 0, state: "kept" });
    }),
);

it.effect(
  "shows no open on a paper whose file the device holds: a kept paper keeps its mark from the tap on, and an open read from the device shows none",
  () =>
    Effect.gen(function* () {
      const { keep, set } = yield* keepOf();
      const opens = makeOpens(() => 0);
      const files = yield* onDeviceFiles(keep, opens);
      yield* set("PRNT2345", KEPT);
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
        atTap: atTap?.kind,
        reading: files.get("PRNT2345")?.kind,
        asked: asked?.kind,
        fromDevice: files.get("SCND2345"),
      }).toEqual({
        atTap: "kept",
        reading: "kept",
        asked: "opening",
        fromDevice: null,
      });
    }),
);
