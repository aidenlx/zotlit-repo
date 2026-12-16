import { Effect, Stream } from "effect";

import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type {
  DeviceMark,
  OnDeviceFiles,
} from "@zotlit/query-views/core/query-view/on-device.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { itemLook, stepItem } from "./item-files.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import type { Opens } from "./open-progress.ts";

const sameMark = (a: DeviceMark | null, b: DeviceMark | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.icon === b.icon &&
    a.label === b.label &&
    a.progress === b.progress &&
    a.stopReason === b.stopReason);

const keyOf = (itemKey: string) => {
  const parsed = parseIndexedKey(itemKey);
  return parsed && formatIndexedKey(parsed.key, parsed.groupID);
};

interface Entry {
  mark: DeviceMark | null;
  readonly listeners: Set<() => void>;
  readonly unopened: () => void;
}

export const onDeviceFiles = Effect.fnUntraced(function* (
  keep: KeepOnDeviceShape,
  opens: Opens,
) {
  const bridge = yield* scopedBridge;
  const entries = new Map<string, Entry>();
  const markOf = (key: string) =>
    itemLook(
      stepItem(bridge.runSync(keep.watch(key)), {
        kind: "open",
        open: opens.itemState(key),
      }),
    ).mark;
  const settle = (entry: Entry, key: string) => {
    const mark = markOf(key);
    if (sameMark(entry.mark, mark)) return false;
    entry.mark = mark;
    return true;
  };
  const entryOf = (key: string) => {
    const existing = entries.get(key);
    if (existing !== undefined) {
      settle(existing, key);
      return existing;
    }
    const listeners = new Set<() => void>();
    const added: Entry = {
      mark: markOf(key),
      listeners,
      unopened: opens.subscribeItem(key, () => {
        if (!settle(added, key)) return;
        for (const listener of listeners) listener();
      }),
    };
    entries.set(key, added);
    return added;
  };
  const forget = (key: string, entry: Entry) => {
    entry.unopened();
    entries.delete(key);
  };

  const refresh = Effect.sync(() => {
    const woken: (() => void)[] = [];
    for (const [key, entry] of entries) {
      if (entry.listeners.size === 0) {
        forget(key, entry);
        continue;
      }
      if (settle(entry, key)) woken.push(...entry.listeners);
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
        ? entry.mark
        : entryOf(key).mark;
    },
    subscribe: (itemKey, listener) => {
      const key = keyOf(itemKey);
      if (key === null) return () => {};
      const entry = entryOf(key);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0 && entries.get(key) === entry)
          forget(key, entry);
      };
    },
  };
  return files;
});
