import { Effect, Stream } from "effect";

import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type {
  OnDevice,
  OnDeviceFiles,
} from "@zotlit/query-views/core/query-view/on-device.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { KeepOnDeviceShape, KeepStatus } from "./keep-on-device.ts";
import { percentOf, stopTitle } from "./keep-on-device.ts";

const KEPT: OnDevice = { kind: "kept" };

function onDeviceOf(status: KeepStatus): OnDevice | null {
  if (!status.kept) return null;
  const { download } = status;
  if (download?.state === "running")
    return { kind: "fetching", percent: percentOf(download) };
  if (download?.state === "failed")
    return { kind: "failed", reason: stopTitle(download.reason) };
  return KEPT;
}

const tagOf = (state: OnDevice | null) => {
  if (state === null) return "";
  switch (state.kind) {
    case "fetching":
      return `fetching ${state.percent}`;
    case "failed":
      return `failed ${state.reason}`;
    case "kept":
      return state.kind;
  }
};

const keyOf = (itemKey: string) => {
  const parsed = parseIndexedKey(itemKey);
  return parsed && formatIndexedKey(parsed.key, parsed.groupID);
};

interface Entry {
  state: OnDevice | null;
  readonly listeners: Set<() => void>;
}

/**
 * The files of each item on the device, for the rows that show them. Each
 * change of KeepOnDevice re-reads only the items that a row listens to now,
 * and wakes only the rows of an item whose state changed. An item with no
 * row is read at the ask, and its entry goes at the next change.
 */
export const onDeviceFiles = Effect.fnUntraced(function* (
  keep: KeepOnDeviceShape,
) {
  const bridge = yield* scopedBridge;
  const entries = new Map<string, Entry>();
  const read = (key: string) => onDeviceOf(bridge.runSync(keep.status(key)));
  const entryOf = (key: string) => {
    const state = read(key);
    const entry = entries.get(key);
    if (entry === undefined) {
      const added: Entry = { state, listeners: new Set() };
      entries.set(key, added);
      return added;
    }
    if (tagOf(entry.state) !== tagOf(state)) entry.state = state;
    return entry;
  };

  const refresh = Effect.gen(function* () {
    const woken: (() => void)[] = [];
    for (const [key, entry] of entries) {
      if (entry.listeners.size === 0) {
        entries.delete(key);
        continue;
      }
      const status = yield* keep.status(key);
      const state = onDeviceOf(status);
      if (tagOf(entry.state) === tagOf(state)) continue;
      entry.state = state;
      woken.push(...entry.listeners);
    }
    for (const listener of woken) listener();
  });
  yield* Effect.forkScoped(Stream.runForEach(keep.changes, () => refresh));

  const files: OnDeviceFiles = {
    get: (itemKey) => {
      const key = keyOf(itemKey);
      if (key === null) return null;
      const entry = entries.get(key);
      return entry !== undefined && entry.listeners.size > 0
        ? entry.state
        : entryOf(key).state;
    },
    subscribe: (itemKey, listener) => {
      const key = keyOf(itemKey);
      if (key === null) return () => {};
      const entry = entryOf(key);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0 && entries.get(key) === entry)
          entries.delete(key);
      };
    },
  };
  return files;
});
