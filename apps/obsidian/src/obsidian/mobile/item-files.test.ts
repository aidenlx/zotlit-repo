import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";

import type { ItemActivity, ItemEvent, ItemFiles } from "./item-files.ts";
import {
  CLOUD,
  IDLE,
  itemFiles,
  withOpen,
  itemLook,
  KEPT,
  KEPT_ICON,
  stepItem,
} from "./item-files.ts";

const run = (state: ItemActivity, ...events: ItemEvent[]) =>
  events.reduce(stepItem, state);
const selected = { kind: "idle", kept: true } as const;

const files = (...keys: string[]): ItemEvent => ({
  kind: "files",
  files: keys,
});
const start = (key: string, total: number): ItemEvent => ({
  kind: "file",
  key,
  event: { kind: "start", done: 0, total },
});
const progress = (key: string, done: number): ItemEvent => ({
  kind: "file",
  key,
  event: { kind: "progress", done },
});
const finish = (key: string): ItemEvent => ({
  kind: "file",
  key,
  event: { kind: "finish" },
});
const fail = (key: string, reason: KeepStop): ItemEvent => ({
  kind: "file",
  key,
  event: { kind: "fail", reason },
});

const settle = { kind: "settle" } as const;
const DOWNLOADED: ItemFiles = { kind: "downloaded" };
const downloadingAt = (kept: boolean, done: number, total = 40) => {
  const state = run(
    IDLE,
    { kind: kept ? "keep" : "download" },
    files("A"),
    start("A", total),
    progress("A", done),
  );
  if (state.kind !== "downloading")
    throw new Error("Expected a running download");
  return state;
};
const stopped = (kept: boolean, held: "none" | "partial") =>
  ({
    kind: "stopped",
    kept,
    reason: "offline",
    held,
  }) as const;

const kindAndKept = (state: ItemActivity) => ({
  kind: state.kind,
  kept: "kept" in state ? state.kept : null,
});

const titlesOf = (state: ItemFiles) =>
  itemLook(state).menu.map(({ title, checked, command }) => ({
    title,
    checked,
    command,
  }));

const DOWNLOAD = {
  title: m.keep_menu_download(),
  checked: null,
  command: "download",
};
const REMOVE = {
  title: m.keep_menu_remove(),
  checked: null,
  command: "remove",
};
const KEEP = { title: m.keep_menu_keep(), checked: false, command: "keep" };
const KEPT_ENTRY = {
  title: m.keep_menu_keep(),
  checked: true,
  command: "unkeep",
};
const stop = (percent: number) => ({
  title: m.keep_menu_stop({ percent }),
  checked: null,
  command: "stop",
});
const STOP_RUNNING = {
  title: m.keep_menu_stop_running(),
  checked: null,
  command: "stop",
};

describe("the state of the PDFs of an item", () => {
  it("downloads all PDFs of the item at Keep and at Download full PDF, and keeps the item only at Keep", () => {
    const both = [files("A", "B"), start("A", 10), finish("A"), start("B", 30)];
    expect({
      keepRuns: run(IDLE, { kind: "keep" }, ...both).kind,
      kept: run(IDLE, { kind: "keep" }, ...both, finish("B"), settle),
      downloaded: run(IDLE, { kind: "download" }, ...both, finish("B"), settle),
      oneStopped: run(
        IDLE,
        { kind: "download" },
        ...both,
        fail("B", "offline"),
        settle,
      ),
      noPdf: run(IDLE, { kind: "download" }, files(), settle),
    }).toEqual({
      keepRuns: "downloading",
      kept: selected,
      downloaded: IDLE,
      oneStopped: { kind: "stopped", kept: false, reason: "offline" },
      noPdf: IDLE,
    });
  });

  it("turns Keep on and off during a download with no new download, and a kept item ends kept", () => {
    const plain = downloadingAt(false, 16);
    const keptNow = stepItem(plain, { kind: "keep" });
    const unkeptNow = stepItem(keptNow, { kind: "unkeep" });
    expect({
      keptNow,
      unkeptNow,
      ends: run(keptNow, finish("A"), settle),
      endsUnkept: run(unkeptNow, finish("A"), settle),
    }).toEqual({
      keptNow: { ...plain, kept: true },
      unkeptNow: plain,
      ends: selected,
      endsUnkept: IDLE,
    });
  });

  it("leaves an item only in the cloud and not kept at Stop download and at Remove from this device, also a kept one", () => {
    expect({
      stopKept: stepItem(downloadingAt(true, 16), { kind: "stop" }),
      stopPlain: stepItem(downloadingAt(false, 16), { kind: "stop" }),
      removeKept: stepItem(selected, { kind: "remove" }),
      removeDownloaded: stepItem(IDLE, { kind: "remove" }),
      removeStopped: stepItem(stopped(true, "partial"), { kind: "remove" }),
    }).toEqual({
      stopKept: IDLE,
      stopPlain: IDLE,
      removeKept: IDLE,
      removeDownloaded: IDLE,
      removeStopped: IDLE,
    });
  });

  it("starts a stopped download again only at Download full PDF, and keeps it as kept or not", () => {
    expect({
      keepAgain: stepItem(
        { kind: "stopped", kept: true, reason: "offline" },
        { kind: "keep" },
      ),
      keptRestart: kindAndKept(
        stepItem(
          { kind: "stopped", kept: true, reason: "offline" },
          { kind: "download" },
        ),
      ),
      plainRestart: kindAndKept(
        stepItem(stopped(false, "none"), { kind: "download" }),
      ),
      unkeep: stepItem(stopped(true, "partial"), { kind: "unkeep" }),
    }).toEqual({
      keepAgain: { kind: "stopped", kept: true, reason: "offline" },
      keptRestart: { kind: "downloading", kept: true },
      plainRestart: { kind: "downloading", kept: false },
      unkeep: IDLE,
    });
  });

  it("derives availability independently of the Keep selection", () => {
    expect(itemFiles(IDLE, "whole")).toEqual(DOWNLOADED);
    expect(itemFiles(selected, "whole")).toEqual(KEPT);
    for (const held of ["partial", "none"] as const) {
      expect(itemFiles(IDLE, held)).toEqual({ kind: "cloud", held });
      const unavailable = itemFiles(selected, held);
      expect(itemLook(unavailable).mark).toBeNull();
      expect(titlesOf(unavailable)).toEqual(
        held === "partial"
          ? [DOWNLOAD, REMOVE, KEPT_ENTRY]
          : [DOWNLOAD, KEPT_ENTRY],
      );
    }
  });

  it("returns the same state for a byte count that moves no whole percent, so no row wakes", () => {
    const at = downloadingAt(true, 16, 4000);
    expect(stepItem(at, progress("A", 20))).toBe(at);
  });
});

describe("the menu entries and the list mark of each state", () => {
  it("gives Download full PDF, Stop download, Remove from this device and Keep on this device as each state allows", () => {
    expect({
      cloud: titlesOf(CLOUD),
      part: titlesOf({ kind: "cloud", held: "partial" }),
      waiting: titlesOf(
        itemFiles(stepItem(IDLE, { kind: "download" }), "none"),
      ),
      noByte: titlesOf(downloadingAt(false, 0)),
      downloading: titlesOf(downloadingAt(false, 16)),
      keptDownloading: titlesOf(downloadingAt(true, 16)),
      oneOfTwo: titlesOf(
        itemFiles(
          run(
            IDLE,
            { kind: "download" },
            files("A", "B"),
            start("A", 10),
            finish("A"),
          ),
          "partial",
        ),
      ),
      downloaded: titlesOf(DOWNLOADED),
      kept: titlesOf(KEPT),
      stoppedEmpty: titlesOf(stopped(true, "none")),
      stoppedPart: titlesOf(stopped(false, "partial")),
    }).toEqual({
      cloud: [DOWNLOAD, KEEP],
      part: [DOWNLOAD, REMOVE, KEEP],
      waiting: [STOP_RUNNING, KEEP],
      noByte: [STOP_RUNNING, KEEP],
      downloading: [stop(40), REMOVE, KEEP],
      keptDownloading: [stop(40), REMOVE, KEPT_ENTRY],
      oneOfTwo: [STOP_RUNNING, REMOVE, KEEP],
      downloaded: [REMOVE, KEEP],
      kept: [REMOVE, KEPT_ENTRY],
      stoppedEmpty: [DOWNLOAD, KEPT_ENTRY],
      stoppedPart: [DOWNLOAD, REMOVE, KEEP],
    });
  });

  it("marks a downloaded item with a hollow check and a kept one with a filled check, and an item only in the cloud with none", () => {
    expect({
      cloud: itemLook({ kind: "cloud", held: "partial" }).mark,
      downloaded: itemLook(DOWNLOADED).mark,
      kept: itemLook(KEPT).mark,
      downloading: itemLook(downloadingAt(true, 16)).mark,
      waiting: itemLook(itemFiles(stepItem(IDLE, { kind: "download" }), "none"))
        .mark,
      stopped: itemLook({
        kind: "stopped",
        kept: true,
        reason: "signed-out",
        held: "none",
      }).mark,
    }).toEqual({
      cloud: null,
      downloaded: {
        kind: "downloaded",
        icon: "circle-check",
        label: m.keep_mark_downloaded(),
        progress: null,
        stopReason: null,
      },
      kept: {
        kind: "kept",
        icon: KEPT_ICON,
        label: m.keep_mark_kept(),
        progress: null,
        stopReason: null,
      },
      downloading: {
        kind: "downloading",
        icon: "arrow-down-to-line",
        label: m.keep_mark_downloading({ percent: 40 }),
        progress: null,
        stopReason: null,
      },
      waiting: {
        kind: "downloading",
        icon: "arrow-down-to-line",
        label: m.keep_notice_downloading(),
        progress: null,
        stopReason: null,
      },
      stopped: {
        kind: "stopped",
        icon: "circle-alert",
        label: m.keep_mark_stopped(),
        progress: null,
        stopReason: m.keep_stop_signed_out(),
      },
    });
  });

  it("marks an open with its percent when its size is known and its bytes when it is not, and shows none on an item that the device holds", () => {
    const opening = (received: number, total: number | null) =>
      itemLook(
        withOpen(CLOUD, { kind: "fetching", received, total, from: null }),
      ).mark?.progress;
    expect({
      asked: itemLook(withOpen(CLOUD, { kind: "asked" })).mark,
      bytes: [opening(420_000, null), opening(2_500_000, null)],
      percent: opening(2_500_000, 10_000_000),
      kept: itemLook(withOpen(KEPT, { kind: "asked" })).mark?.kind,
      downloaded: itemLook(withOpen(DOWNLOADED, { kind: "asked" })).mark?.kind,
      menu: titlesOf(withOpen(KEPT, { kind: "asked" })),
    }).toEqual({
      asked: {
        kind: "opening",
        icon: "arrow-down-to-line",
        label: m.open_mark_opening(),
        progress: null,
        stopReason: null,
      },
      bytes: ["420 KB", "2.5 MB"],
      percent: "25%",
      kept: "kept",
      downloaded: "downloaded",
      menu: [REMOVE, KEPT_ENTRY],
    });
  });
});
