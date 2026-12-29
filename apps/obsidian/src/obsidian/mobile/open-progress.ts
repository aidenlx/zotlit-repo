import type { WorkspaceLeaf } from "obsidian";

import type { PageTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { FileSyncSourceId } from "@zotlit/plugin-services/core/attachment-file/file-sync.ts";

export type OpenState =
  | { readonly kind: "asked" }
  | { readonly kind: "on-device" }
  | {
      readonly kind: "fetching";
      readonly from: FileSyncSourceId | null;
      readonly received: number;
      readonly total: number | null;
    }
  | { readonly kind: "opened" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "stopped" };

export type RunningOpen = Extract<
  OpenState,
  { readonly kind: "asked" | "on-device" | "fetching" }
>;

export type OpenEvent =
  | { readonly kind: "tap" }
  | { readonly kind: "on-device" }
  | {
      readonly kind: "bytes";
      readonly from: FileSyncSourceId | null;
      readonly added: number;
      readonly total: number | null;
    }
  | { readonly kind: "drawn" }
  | { readonly kind: "waits" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "stop" };

export type OpenAct = "start" | "join" | "stop" | "none";

export interface OpenStep {
  readonly state: OpenState;
  readonly act: OpenAct;
}

export const isRunning = (state: OpenState | null): state is RunningOpen =>
  state?.kind === "asked" ||
  state?.kind === "on-device" ||
  state?.kind === "fetching";

const ASKED: OpenState = { kind: "asked" };

export function openStep(state: OpenState | null, event: OpenEvent): OpenStep {
  if (!isRunning(state))
    return event.kind === "tap"
      ? { state: ASKED, act: "start" }
      : { state: state ?? ASKED, act: "none" };
  switch (event.kind) {
    case "tap":
      return { state, act: "join" };
    case "on-device":
      return { state: { kind: "on-device" }, act: "none" };
    case "bytes": {
      const before = state.kind === "fetching" ? state.received : 0;
      return {
        state: {
          kind: "fetching",
          from: event.from ?? (state.kind === "fetching" ? state.from : null),
          received: before + event.added,
          total:
            event.total ?? (state.kind === "fetching" ? state.total : null),
        },
        act: "none",
      };
    }
    case "drawn":
    case "waits":
      return { state: { kind: "opened" }, act: "none" };
    case "failed":
      return { state: { kind: "failed", reason: event.reason }, act: "none" };
    case "stop":
      return { state: { kind: "stopped" }, act: "stop" };
  }
}

export interface OpenTrace {
  readonly openId: number;
  readonly via: "item" | "target" | "retry" | "restore";
  source: FileSyncSourceId | null;
  stored: boolean | null;
  addressMs: number | null;
  tabMs: number | null;
  networkReads: number;
  networkBytes: number;
  readerReads: number;
  networkMs: number;
  slowestReadMs: number;
  drawnMs: number | null;
  bytesBeforeDrawn: number | null;
}

export interface OpenEntry {
  readonly startedAt: number;
  itemKey: string | null;
  attachmentKey: string | null;
  state: OpenState;
  readonly origin: WorkspaceLeaf | null;
  readonly place: PageTarget | null;
  tab: WorkspaceLeaf | null;
  staleTabs: readonly WorkspaceLeaf[];
  stop: (() => void) | null;
  md5: string | null;
  readonly trace: OpenTrace;
}

type Listeners = Map<string, Set<() => void>>;

const wake = (listeners: Listeners, key: string | null) => {
  if (key === null) return;
  for (const listener of listeners.get(key) ?? []) listener();
};

const listen = (listeners: Listeners, key: string, listener: () => void) => {
  const set = listeners.get(key) ?? new Set();
  listeners.set(key, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(key);
  };
};

export function makeOpens(now: () => number) {
  const entries = new Set<OpenEntry>();
  const items: Listeners = new Map();
  const attachments: Listeners = new Map();
  const lastItems = new Map<string, string | null>();
  let opens = 0;
  const find = (match: (entry: OpenEntry) => boolean) => {
    for (const entry of entries) if (match(entry)) return entry;
    return undefined;
  };
  const all = (match: (entry: OpenEntry) => boolean) =>
    Array.from(entries).filter(match);
  const changed = (entry: OpenEntry) => {
    wake(items, entry.itemKey);
    wake(attachments, entry.attachmentKey);
  };
  return {
    ofItem: (itemKey: string) => find((entry) => entry.itemKey === itemKey),
    ofAttachment: (key: string) => find((entry) => entry.attachmentKey === key),
    allOfItem: (itemKey: string) => all((entry) => entry.itemKey === itemKey),
    allOfAttachment: (key: string) =>
      all((entry) => entry.attachmentKey === key),
    begin(
      keys: {
        readonly itemKey: string | null;
        readonly attachmentKey: string | null;
        readonly origin?: WorkspaceLeaf | null;
        readonly place?: PageTarget | null;
      },
      via: OpenTrace["via"],
    ): OpenEntry {
      const entry: OpenEntry = {
        startedAt: now(),
        origin: null,
        place: null,
        ...keys,
        state: { kind: "asked" },
        tab: null,
        staleTabs: [],
        stop: null,
        md5: null,
        trace: {
          openId: ++opens,
          via,
          source: null,
          stored: null,
          addressMs: null,
          tabMs: null,
          networkReads: 0,
          networkBytes: 0,
          readerReads: 0,
          networkMs: 0,
          slowestReadMs: 0,
          drawnMs: null,
          bytesBeforeDrawn: null,
        },
      };
      entries.add(entry);
      changed(entry);
      return entry;
    },
    since: (entry: OpenEntry) => now() - entry.startedAt,
    lastItemOf: (attachmentKey: string) => lastItems.get(attachmentKey),
    link(entry: OpenEntry, attachmentKey: string) {
      entry.attachmentKey = attachmentKey;
      wake(attachments, attachmentKey);
    },
    step(entry: OpenEntry, event: OpenEvent): OpenStep {
      const step = openStep(entry.state, event);
      if (step.state === entry.state) return step;
      entry.state = step.state;
      if (!isRunning(step.state)) {
        entries.delete(entry);
        if (entry.attachmentKey !== null)
          lastItems.set(entry.attachmentKey, entry.itemKey);
      }
      changed(entry);
      return step;
    },
    itemState: (itemKey: string): RunningOpen | null => {
      const state = find((entry) => entry.itemKey === itemKey)?.state ?? null;
      return isRunning(state) ? state : null;
    },
    attachmentState: (key: string): RunningOpen | null => {
      const state = find((entry) => entry.attachmentKey === key)?.state ?? null;
      return isRunning(state) ? state : null;
    },
    subscribeItem: (itemKey: string, listener: () => void) =>
      listen(items, itemKey, listener),
    subscribeAttachment: (key: string, listener: () => void) =>
      listen(attachments, key, listener),
  };
}

export type Opens = ReturnType<typeof makeOpens>;
