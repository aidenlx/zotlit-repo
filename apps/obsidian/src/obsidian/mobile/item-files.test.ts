import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";

import type { ItemEvent, ItemFiles } from "./item-files.ts";
import { CLOUD, itemLook, KEPT, KEPT_ICON, stepItem } from "./item-files.ts";

const run = (state: ItemFiles, ...events: ItemEvent[]) =>
  events.reduce(stepItem, state);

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

const DOWNLOADED: ItemFiles = { kind: "downloaded" };
const downloadingAt = (kept: boolean, done: number, total = 40): ItemFiles =>
  run(
    CLOUD,
    { kind: kept ? "keep" : "download" },
    files("A"),
    start("A", total),
    progress("A", done),
  );
const stopped = (kept: boolean, held: "none" | "partial"): ItemFiles => ({
  kind: "stopped",
  kept,
  reason: "offline",
  held,
});

const kindAndKept = (state: ItemFiles) => ({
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
  it("downloads all PDFs of the item at Keep and at Download now, and keeps the item only at Keep", () => {
    const both = [files("A", "B"), start("A", 10), finish("A"), start("B", 30)];
    expect({
      keepRuns: run(CLOUD, { kind: "keep" }, ...both).kind,
      kept: run(CLOUD, { kind: "keep" }, ...both, finish("B")),
      downloaded: run(CLOUD, { kind: "download" }, ...both, finish("B")),
      oneStopped: run(
        CLOUD,
        { kind: "download" },
        ...both,
        fail("B", "offline"),
      ),
      noPdf: run(CLOUD, { kind: "download" }, files()),
    }).toEqual({
      keepRuns: "downloading",
      kept: KEPT,
      downloaded: DOWNLOADED,
      oneStopped: stopped(false, "partial"),
      noPdf: CLOUD,
    });
  });

  it("turns Keep on and off during a download with no new download, and a kept item ends kept", () => {
    const plain = downloadingAt(false, 16);
    const keptNow = stepItem(plain, { kind: "keep" });
    const unkeptNow = stepItem(keptNow, { kind: "unkeep" });
    expect({
      keptNow,
      unkeptNow,
      ends: run(keptNow, finish("A")),
      endsUnkept: run(unkeptNow, finish("A")),
    }).toEqual({
      keptNow: { ...plain, kept: true },
      unkeptNow: plain,
      ends: KEPT,
      endsUnkept: DOWNLOADED,
    });
  });

  it("leaves an item only in the cloud and not kept at Stop download and at Remove download, also a kept one", () => {
    expect({
      stopKept: stepItem(downloadingAt(true, 16), { kind: "stop" }),
      stopPlain: stepItem(downloadingAt(false, 16), { kind: "stop" }),
      removeKept: stepItem(KEPT, { kind: "remove" }),
      removeDownloaded: stepItem(DOWNLOADED, { kind: "remove" }),
      removeStopped: stepItem(stopped(true, "partial"), { kind: "remove" }),
    }).toEqual({
      stopKept: CLOUD,
      stopPlain: CLOUD,
      removeKept: CLOUD,
      removeDownloaded: CLOUD,
      removeStopped: CLOUD,
    });
  });

  it("starts a stopped download again only at Download now, and keeps it as kept or not", () => {
    expect({
      keepAgain: stepItem(stopped(true, "none"), { kind: "keep" }),
      keptRestart: kindAndKept(
        stepItem(stopped(true, "none"), { kind: "download" }),
      ),
      plainRestart: kindAndKept(
        stepItem(stopped(false, "none"), { kind: "download" }),
      ),
      unkeep: stepItem(stopped(true, "partial"), { kind: "unkeep" }),
    }).toEqual({
      keepAgain: stopped(true, "none"),
      keptRestart: { kind: "downloading", kept: true },
      plainRestart: { kind: "downloading", kept: false },
      unkeep: { kind: "cloud", held: "partial" },
    });
  });

  it("follows what the device holds of an item that no download runs for", () => {
    expect({
      all: stepItem(CLOUD, { kind: "held", held: "whole" }),
      part: stepItem(CLOUD, { kind: "held", held: "partial" }),
      gone: stepItem(DOWNLOADED, { kind: "held", held: "none" }),
      kept: stepItem(KEPT, { kind: "held", held: "none" }),
      stopped: stepItem(stopped(true, "none"), {
        kind: "held",
        held: "partial",
      }),
    }).toEqual({
      all: DOWNLOADED,
      part: { kind: "cloud", held: "partial" },
      gone: CLOUD,
      kept: KEPT,
      stopped: stopped(true, "partial"),
    });
  });

  it("returns the same state for a byte count that moves no whole percent, so no row wakes", () => {
    const at = downloadingAt(true, 16, 4000);
    expect(stepItem(at, progress("A", 20))).toBe(at);
  });
});

describe("the menu entries, the Reader button and the list mark of each state", () => {
  it("gives Download now, Stop download, Remove download and Keep on this device as each state allows", () => {
    expect({
      cloud: titlesOf(CLOUD),
      part: titlesOf({ kind: "cloud", held: "partial" }),
      waiting: titlesOf(stepItem(CLOUD, { kind: "download" })),
      noByte: titlesOf(downloadingAt(false, 0)),
      downloading: titlesOf(downloadingAt(false, 16)),
      keptDownloading: titlesOf(downloadingAt(true, 16)),
      oneOfTwo: titlesOf(
        run(
          CLOUD,
          { kind: "download" },
          files("A", "B"),
          start("A", 10),
          finish("A"),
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

  it("makes the Reader button a toggle of Keep on this device that shows the filled check of a kept row and stops a kept download", () => {
    const button = (state: ItemFiles) => {
      const { icon, pressed, text, tap } = itemLook(state).toolbar;
      return { icon, pressed, text, tap };
    };
    expect({
      cloud: button(CLOUD),
      downloaded: button(DOWNLOADED),
      downloading: button(downloadingAt(false, 16)),
      keptDownloading: button(downloadingAt(true, 16)),
      kept: button(KEPT),
      stopped: button(stopped(true, "none")),
    }).toEqual({
      cloud: {
        icon: "arrow-down-to-line",
        pressed: false,
        text: "",
        tap: "keep",
      },
      downloaded: {
        icon: "arrow-down-to-line",
        pressed: false,
        text: "",
        tap: "keep",
      },
      downloading: {
        icon: "arrow-down-to-line",
        pressed: false,
        text: "40%",
        tap: "keep",
      },
      keptDownloading: {
        icon: "circle-stop",
        pressed: true,
        text: "40%",
        tap: "stop",
      },
      kept: { icon: KEPT_ICON, pressed: true, text: "", tap: "unkeep" },
      stopped: { icon: "circle-alert", pressed: true, text: "", tap: "unkeep" },
    });
  });

  it("marks a downloaded item with a hollow check and a kept one with a filled check, and an item only in the cloud with none", () => {
    expect({
      cloud: itemLook({ kind: "cloud", held: "partial" }).mark,
      downloaded: itemLook(DOWNLOADED).mark,
      kept: itemLook(KEPT).mark,
      downloading: itemLook(downloadingAt(true, 16)).mark,
      waiting: itemLook(stepItem(CLOUD, { kind: "download" })).mark,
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
        stepItem(CLOUD, {
          kind: "open",
          open: { kind: "fetching", received, total, from: null },
        }),
      ).mark?.progress;
    expect({
      asked: itemLook(
        stepItem(CLOUD, { kind: "open", open: { kind: "asked" } }),
      ).mark,
      bytes: [opening(420_000, null), opening(2_500_000, null)],
      percent: opening(2_500_000, 10_000_000),
      kept: itemLook(stepItem(KEPT, { kind: "open", open: { kind: "asked" } }))
        .mark?.kind,
      downloaded: itemLook(
        stepItem(DOWNLOADED, { kind: "open", open: { kind: "asked" } }),
      ).mark?.kind,
      menu: titlesOf(stepItem(KEPT, { kind: "open", open: { kind: "asked" } })),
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
