import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  DownloadEvent,
  FileDownload,
  ItemKeep,
  KeepStop,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  itemKeep,
  QUEUED,
  stepDownload,
} from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import type { DeviceMark } from "@zotlit/query-views/core/query-view/on-device.ts";

import type { RunningOpen } from "./open-progress.ts";
import { stopTitle } from "./stop-notice.ts";

export type Held = "none" | "partial" | "whole";

type Downloads = ReadonlyMap<string, FileDownload>;

export type ItemActivity =
  | { readonly kind: "idle"; readonly kept: boolean }
  | {
      readonly kind: "downloading";
      readonly kept: boolean;
      readonly files: Downloads;
    }
  | {
      readonly kind: "stopped";
      readonly kept: boolean;
      readonly reason: KeepStop;
    };

type Settled =
  | {
      readonly kind: "cloud";
      readonly held: Exclude<Held, "whole">;
      readonly kept?: true;
    }
  | { readonly kind: "downloaded" }
  | { readonly kind: "kept" }
  | Extract<ItemActivity, { kind: "downloading" }>
  | (Extract<ItemActivity, { kind: "stopped" }> & { readonly held: Held });

export type ItemFiles =
  | Settled
  | {
      readonly kind: "opening";
      readonly received: number;
      readonly total: number | null;
      readonly settled: Settled;
    };

export type ItemCommand = "keep" | "unkeep" | "download" | "stop" | "remove";

export type ItemEvent =
  | { readonly kind: ItemCommand | "settle" }
  | { readonly kind: "files"; readonly files: readonly string[] | null }
  | {
      readonly kind: "file";
      readonly key: string;
      readonly event: DownloadEvent;
    };

export const IDLE = { kind: "idle", kept: false } as const;
export const CLOUD = {
  kind: "cloud",
  held: "none",
} as const satisfies ItemFiles;
const DOWNLOADED: Settled = { kind: "downloaded" };
export const KEPT = { kind: "kept" } as const satisfies ItemFiles;
const UNREAD: FileDownload = { state: "failed", reason: "failed", total: 0 };

const downloading = (kept: boolean): ItemActivity => ({
  kind: "downloading",
  kept,
  files: new Map([["", QUEUED]]),
});

export function itemFiles(activity: ItemActivity, held: Held): Settled {
  switch (activity.kind) {
    case "downloading":
      return activity;
    case "stopped":
      return { ...activity, held };
    case "idle":
      if (held === "whole") return activity.kept ? KEPT : DOWNLOADED;
      return activity.kept
        ? { kind: "cloud", kept: true, held }
        : { kind: "cloud", held };
  }
}

const holdsBytes = (files: Downloads) =>
  [...files.values()].some(
    (file) =>
      file.state === "done" || (file.state === "running" && file.done > 0),
  );

/**
 * `null` while no byte is counted: Obsidian's `requestUrl` gives an answer only
 * whole, so a download can run for long with nothing known about its bytes.
 */
export const percentOf = (download: ItemKeep) =>
  download.state === "running" && download.done > 0
    ? Math.floor((download.done / download.total) * 100)
    : null;

const settle = (kept: boolean, files: Downloads): ItemActivity => {
  const summary = itemKeep(files.values());
  switch (summary.state) {
    case "running":
      return { kind: "downloading", kept, files };
    case "done":
    case "cancelled":
      return { kind: "idle", kept };
    case "failed":
      return { kind: "stopped", kept, reason: summary.reason };
  }
};

function stepFile(
  state: Extract<Settled, { readonly kind: "downloading" }>,
  key: string,
  event: DownloadEvent,
): ItemActivity {
  const before = state.files.get(key) ?? QUEUED;
  const after = stepDownload(before, event);
  if (after === before) return state;
  const files = new Map(state.files).set(key, after);
  const samePercent =
    event.kind === "progress" &&
    percentOf(itemKeep(files.values())) ===
      percentOf(itemKeep(state.files.values()));
  return samePercent ? state : { ...state, files };
}

export function withOpen(
  state: ItemFiles,
  open: RunningOpen | null,
): ItemFiles {
  const settled = state.kind === "opening" ? state.settled : state;
  if (open === null || open.kind === "on-device") return settled;
  if (open.kind === "asked")
    return settled.kind === "kept" || settled.kind === "downloaded"
      ? settled
      : { kind: "opening", received: 0, total: null, settled };
  return {
    kind: "opening",
    received: open.received,
    total: open.total,
    settled,
  };
}

export function stepItem(state: ItemActivity, event: ItemEvent): ItemActivity {
  switch (event.kind) {
    case "keep":
      if (state.kept) return state;
      return state.kind === "downloading"
        ? { ...state, kept: true }
        : downloading(true);
    case "unkeep":
      if (!state.kept) return state;
      return state.kind === "downloading" ? { ...state, kept: false } : IDLE;
    case "download":
      return state.kind === "downloading" ? state : downloading(state.kept);
    case "stop":
      return state.kind === "downloading" ? IDLE : state;
    case "remove":
      return IDLE;
    case "settle":
      return state.kind === "downloading"
        ? settle(state.kept, state.files)
        : state;
    case "files":
      return state.kind === "downloading"
        ? {
            ...state,
            files: new Map(
              event.files === null
                ? [["", UNREAD]]
                : event.files.map((key) => [key, QUEUED]),
            ),
          }
        : state;
    case "file":
      return state.kind === "downloading"
        ? stepFile(state, event.key, event.event)
        : state;
  }
}

interface MenuEntry {
  readonly title: string;
  readonly icon: string;
  readonly checked: boolean | null;
  readonly command: ItemCommand;
}

interface ItemLook {
  readonly menu: readonly MenuEntry[];
  readonly mark: DeviceMark | null;
}

export const KEPT_ICON = "zotlit-kept";

export const FILLED_CIRCLE_CHECK_SVG =
  '<g transform="scale(4.1666667)" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="currentColor"/><path d="m9 12 2 2 4-4" stroke="var(--background-primary)"/></g>';

const stopDownloadLabel = (percent: number | null) =>
  percent === null ? m.keep_menu_stop_running() : m.keep_menu_stop({ percent });

const downloadNow = (): MenuEntry => ({
  title: m.keep_menu_download(),
  icon: "arrow-down-to-line",
  checked: null,
  command: "download",
});
const remove = (): MenuEntry => ({
  title: m.keep_menu_remove(),
  icon: "trash-2",
  checked: null,
  command: "remove",
});
const keepEntry = (kept: boolean): MenuEntry => ({
  title: m.keep_menu_keep(),
  icon: "circle-check",
  checked: kept,
  command: kept ? "unkeep" : "keep",
});

const MEGABYTE = 1_000_000;

const bytesText = (bytes: number) =>
  bytes < MEGABYTE
    ? `${Math.max(1, Math.round(bytes / 1000)).toString()} KB`
    : `${(bytes / MEGABYTE).toFixed(1)} MB`;

function openingMark(
  state: Extract<ItemFiles, { readonly kind: "opening" }>,
): DeviceMark {
  const progress =
    state.total !== null && state.total > 0
      ? `${Math.floor((state.received / state.total) * 100).toString()}%`
      : state.received > 0
        ? bytesText(state.received)
        : null;
  return {
    kind: "opening",
    icon: "arrow-down-to-line",
    label:
      progress === null
        ? m.open_mark_opening()
        : m.open_mark_opening_progress({ progress }),
    progress,
    stopReason: null,
  };
}

export function itemLook(state: ItemFiles): ItemLook {
  switch (state.kind) {
    case "opening":
      return { ...itemLook(state.settled), mark: openingMark(state) };
    case "cloud":
      return {
        menu:
          state.held === "partial"
            ? [downloadNow(), remove(), keepEntry(!!state.kept)]
            : [downloadNow(), keepEntry(!!state.kept)],
        mark: null,
      };
    case "downloaded":
      return {
        menu: [remove(), keepEntry(false)],
        mark: {
          kind: "downloaded",
          icon: "circle-check",
          label: m.keep_mark_downloaded(),
          progress: null,
          stopReason: null,
        },
      };
    case "kept":
      return {
        menu: [remove(), keepEntry(true)],
        mark: {
          kind: "kept",
          icon: KEPT_ICON,
          label: m.keep_mark_kept(),
          progress: null,
          stopReason: null,
        },
      };
    case "downloading": {
      const percent = percentOf(itemKeep(state.files.values()));
      return {
        menu: [
          {
            title: stopDownloadLabel(percent),
            icon: "circle-stop",
            checked: null,
            command: "stop",
          },
          ...(holdsBytes(state.files) ? [remove()] : []),
          keepEntry(state.kept),
        ],
        mark: {
          kind: "downloading",
          icon: "arrow-down-to-line",
          label:
            percent === null
              ? m.keep_notice_downloading()
              : m.keep_mark_downloading({ percent }),
          progress: null,
          stopReason: null,
        },
      };
    }
    case "stopped":
      return {
        menu:
          state.held === "none"
            ? [downloadNow(), keepEntry(state.kept)]
            : [downloadNow(), remove(), keepEntry(state.kept)],
        mark: {
          kind: "stopped",
          icon: "circle-alert",
          label: m.keep_mark_stopped(),
          progress: null,
          stopReason: stopTitle(state.reason),
        },
      };
  }
}
