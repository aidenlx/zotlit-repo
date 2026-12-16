import type { IconButtonSpec } from "@zotlit/annotations/obsidian/pdf-annotation-editor/icon-button.ts";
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

export type Downloads = ReadonlyMap<string, FileDownload>;

type Settled =
  | { readonly kind: "cloud"; readonly held: Exclude<Held, "whole"> }
  | { readonly kind: "downloaded" }
  | { readonly kind: "kept" }
  | {
      readonly kind: "downloading";
      readonly kept: boolean;
      readonly files: Downloads;
    }
  | {
      readonly kind: "stopped";
      readonly kept: boolean;
      readonly reason: KeepStop;
      readonly held: Held;
    };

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
  | { readonly kind: ItemCommand }
  | { readonly kind: "files"; readonly files: readonly string[] | null }
  | {
      readonly kind: "file";
      readonly key: string;
      readonly event: DownloadEvent;
    }
  | { readonly kind: "held"; readonly held: Held }
  | { readonly kind: "open"; readonly open: RunningOpen | null };

export const CLOUD = {
  kind: "cloud",
  held: "none",
} as const satisfies ItemFiles;
const DOWNLOADED: Settled = { kind: "downloaded" };
export const KEPT = { kind: "kept" } as const satisfies ItemFiles;
const UNREAD: FileDownload = { state: "failed", reason: "failed", total: 0 };

const downloading = (kept: boolean): Settled => ({
  kind: "downloading",
  kept,
  files: new Map([["", QUEUED]]),
});

const idle = (held: Held): Settled =>
  held === "whole" ? DOWNLOADED : { kind: "cloud", held };

const holdsBytes = (files: Downloads) =>
  [...files.values()].some(
    (file) =>
      file.state === "done" || (file.state === "running" && file.done > 0),
  );

export const isKept = (state: ItemFiles): boolean => {
  switch (state.kind) {
    case "kept":
      return true;
    case "downloading":
    case "stopped":
      return state.kept;
    case "opening":
      return isKept(state.settled);
    default:
      return false;
  }
};

/**
 * `null` while no byte is counted: Obsidian's `requestUrl` gives an answer only
 * whole, so a download can run for long with nothing known about its bytes.
 */
export const percentOf = (download: ItemKeep) =>
  download.state === "running" && download.done > 0
    ? Math.floor((download.done / download.total) * 100)
    : null;

const settle = (kept: boolean, files: Downloads): Settled => {
  const summary = itemKeep(files.values());
  switch (summary.state) {
    case "running":
      return { kind: "downloading", kept, files };
    case "done":
      if (kept) return KEPT;
      return summary.files > 0 ? DOWNLOADED : CLOUD;
    case "cancelled":
      return kept ? KEPT : CLOUD;
    case "failed":
      return {
        kind: "stopped",
        kept,
        reason: summary.reason,
        held: [...files.values()].some(({ state }) => state === "done")
          ? "partial"
          : "none",
      };
  }
};

function stepFile(
  state: Extract<Settled, { readonly kind: "downloading" }>,
  key: string,
  event: DownloadEvent,
): Settled {
  const before = state.files.get(key) ?? QUEUED;
  const after = stepDownload(before, event);
  if (after === before) return state;
  const files = new Map(state.files).set(key, after);
  const samePercent =
    event.kind === "progress" &&
    percentOf(itemKeep(files.values())) ===
      percentOf(itemKeep(state.files.values()));
  return samePercent ? state : settle(state.kept, files);
}

function withOpen(settled: Settled, open: RunningOpen | null): ItemFiles {
  if (open === null || open.kind === "on-device") return settled;
  if (
    open.kind === "asked" &&
    (settled.kind === "kept" || settled.kind === "downloaded")
  )
    return settled;
  return open.kind === "asked"
    ? { kind: "opening", received: 0, total: null, settled }
    : { kind: "opening", received: open.received, total: open.total, settled };
}

function stepSettled(state: Settled, event: ItemEvent): Settled {
  switch (event.kind) {
    case "keep":
      if (state.kind === "kept") return state;
      if (state.kind === "downloading")
        return state.kept ? state : { ...state, kept: true };
      if (state.kind === "stopped" && state.kept) return state;
      return downloading(true);
    case "unkeep":
      switch (state.kind) {
        case "kept":
          return DOWNLOADED;
        case "downloading":
          return state.kept ? { ...state, kept: false } : state;
        case "stopped":
          return state.kept ? idle(state.held) : state;
        default:
          return state;
      }
    case "download":
      switch (state.kind) {
        case "cloud":
          return downloading(false);
        case "kept":
          return downloading(true);
        case "stopped":
          return downloading(state.kept);
        default:
          return state;
      }
    case "stop":
      return state.kind === "downloading" ? CLOUD : state;
    case "remove":
      return state.kind === "cloud" && state.held === "none" ? state : CLOUD;
    case "files":
      return state.kind === "downloading"
        ? settle(
            state.kept,
            new Map(
              event.files === null
                ? [["", UNREAD]]
                : event.files.map((key) => [key, QUEUED]),
            ),
          )
        : state;
    case "file":
      return state.kind === "downloading"
        ? stepFile(state, event.key, event.event)
        : state;
    case "held":
      switch (state.kind) {
        case "cloud":
          return event.held === state.held ? state : idle(event.held);
        case "downloaded":
          return event.held === "whole" ? state : idle(event.held);
        case "stopped":
          return state.held === event.held
            ? state
            : { ...state, held: event.held };
        default:
          return state;
      }
    case "open":
      return state;
  }
}

export function stepItem(state: ItemFiles, event: ItemEvent): ItemFiles {
  if (state.kind !== "opening")
    return event.kind === "open"
      ? withOpen(state, event.open)
      : stepSettled(state, event);
  if (event.kind === "open") {
    const next = withOpen(state.settled, event.open);
    return next.kind === "opening" &&
      next.received === state.received &&
      next.total === state.total
      ? state
      : next;
  }
  const settled = stepSettled(state.settled, event);
  return settled === state.settled ? state : { ...state, settled };
}

export interface MenuEntry {
  readonly title: string;
  readonly icon: string;
  readonly checked: boolean | null;
  readonly command: ItemCommand;
}

export interface ToolbarLook extends IconButtonSpec {
  readonly text: string;
  readonly tap: ItemCommand;
}

export interface ItemLook {
  readonly menu: readonly MenuEntry[];
  readonly toolbar: ToolbarLook;
  readonly mark: DeviceMark | null;
}

export const KEPT_ICON = "zotlit-kept";

export const FILLED_CIRCLE_CHECK_SVG =
  '<g transform="scale(4.1666667)" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10" fill="currentColor" stroke="currentColor"/><path d="m9 12 2 2 4-4" stroke="var(--background-primary)"/></g>';

export const stopDownloadLabel = (percent: number | null) =>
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

const notKeptLook = (text: string): ToolbarLook => ({
  icon: "arrow-down-to-line",
  tooltip: m.keep_menu_keep(),
  pressed: false,
  text,
  tap: "keep",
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
    detail: null,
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
            ? [downloadNow(), remove(), keepEntry(false)]
            : [downloadNow(), keepEntry(false)],
        toolbar: notKeptLook(""),
        mark: null,
      };
    case "downloaded":
      return {
        menu: [remove(), keepEntry(false)],
        toolbar: notKeptLook(""),
        mark: {
          kind: "downloaded",
          icon: "circle-check",
          label: m.keep_mark_downloaded(),
          progress: null,
          detail: null,
        },
      };
    case "kept":
      return {
        menu: [remove(), keepEntry(true)],
        toolbar: {
          icon: "circle-check",
          tooltip: m.keep_control_kept(),
          pressed: true,
          text: "",
          tap: "unkeep",
        },
        mark: {
          kind: "kept",
          icon: KEPT_ICON,
          label: m.keep_mark_kept(),
          progress: null,
          detail: null,
        },
      };
    case "downloading": {
      const percent = percentOf(itemKeep(state.files.values()));
      const text = percent === null ? "" : `${percent}%`;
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
        toolbar: state.kept
          ? {
              icon: "circle-stop",
              tooltip: stopDownloadLabel(percent),
              pressed: true,
              text,
              tap: "stop",
            }
          : notKeptLook(text),
        mark: {
          kind: "downloading",
          icon: "arrow-down-to-line",
          label:
            percent === null
              ? m.keep_notice_downloading()
              : m.keep_mark_downloading({ percent }),
          progress: null,
          detail: null,
        },
      };
    }
    case "stopped":
      return {
        menu:
          state.held === "none"
            ? [downloadNow(), keepEntry(state.kept)]
            : [downloadNow(), remove(), keepEntry(state.kept)],
        toolbar: state.kept
          ? {
              icon: "circle-alert",
              tooltip: m.keep_control_stopped({
                reason: stopTitle(state.reason),
              }),
              pressed: true,
              text: "",
              tap: "unkeep",
            }
          : notKeptLook(""),
        mark: {
          kind: "stopped",
          icon: "circle-alert",
          label: m.keep_mark_stopped(),
          progress: null,
          detail: stopTitle(state.reason),
        },
      };
  }
}
