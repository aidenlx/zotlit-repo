import { Effect, Stream } from "effect";

import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type {
  OnDevice,
  OnDeviceFiles,
} from "@zotlit/query-views/core/query-view/on-device.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { KeepOnDeviceShape, KeepStatus } from "./keep-on-device.ts";
import { percentOf, stopTitle } from "./keep-on-device.ts";
import type { Opens, RunningOpen } from "./open-progress.ts";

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

const openingOf = (
  open: Exclude<RunningOpen, { readonly kind: "on-device" }>,
): OnDevice =>
  open.kind === "asked"
    ? { kind: "opening", received: 0, total: null }
    : { kind: "opening", received: open.received, total: open.total };

const tagOf = (state: OnDevice | null) => {
  if (state === null) return "";
  switch (state.kind) {
    case "opening":
      return `opening ${state.received} ${state.total}`;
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
  kept: OnDevice | null;
  state: OnDevice | null;
  readonly listeners: Set<() => void>;
  readonly unopened: () => void;
}

export const onDeviceFiles = Effect.fnUntraced(function* (
  keep: KeepOnDeviceShape,
  opens: Opens,
) {
  const bridge = yield* scopedBridge;
  const entries = new Map<string, Entry>();
  const read = (key: string) => onDeviceOf(bridge.runSync(keep.status(key)));
  const merged = (key: string, kept: OnDevice | null) => {
    const open = opens.itemState(key);
    if (
      open === null ||
      open.kind === "on-device" ||
      (open.kind === "asked" && kept?.kind === "kept")
    )
      return kept;
    return openingOf(open);
  };
  const settle = (entry: Entry, key: string) => {
    const state = merged(key, entry.kept);
    if (tagOf(entry.state) === tagOf(state)) return false;
    entry.state = state;
    return true;
  };
  const entryOf = (key: string) => {
    const existing = entries.get(key);
    if (existing !== undefined) {
      existing.kept = read(key);
      settle(existing, key);
      return existing;
    }
    const kept = read(key);
    const listeners = new Set<() => void>();
    const added: Entry = {
      kept,
      state: merged(key, kept),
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

  const refresh = Effect.gen(function* () {
    const woken: (() => void)[] = [];
    for (const [key, entry] of entries) {
      if (entry.listeners.size === 0) {
        forget(key, entry);
        continue;
      }
      const status = yield* keep.status(key);
      entry.kept = onDeviceOf(status);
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
          forget(key, entry);
      };
    },
  };
  return files;
});
