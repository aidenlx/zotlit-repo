import type { PresenceMap } from "#worker/attachment-file/store.ts";
import { describe, expect, it } from "@effect/vitest";

import type { DownloadEvent, FileDownload } from "./keep.ts";
import {
  itemKeep,
  keptItemsOf,
  QUEUED,
  rangesToKeep,
  stepDownload,
} from "./keep.ts";

import { presenceOf } from "#worker/attachment-file/store.ts";

const SIZE = 256;

const presence = (...ranges: (readonly [number, number])[]): PresenceMap =>
  presenceOf(ranges.map(([start, end]) => ({ start, end })));

describe("the kept set", () => {
  it("reads the item keys that a device key holds, and nothing from a value that does not decode", () => {
    expect([
      keptItemsOf(["ABCD2345", "WXYZ6789"]),
      keptItemsOf(null),
      keptItemsOf("ABCD2345"),
      keptItemsOf(["ABCD2345", "not a key"]),
    ]).toEqual([
      new Set(["ABCD2345", "WXYZ6789"]),
      new Set(),
      new Set(),
      new Set(),
    ]);
  });
});

describe("a download", () => {
  const run = (events: readonly DownloadEvent[], from: FileDownload = QUEUED) =>
    events.reduce(stepDownload, from);

  it.each<[string, readonly DownloadEvent[], FileDownload]>([
    [
      "runs with the bytes the store already holds",
      [{ kind: "start", done: 64, total: SIZE }],
      { state: "running", done: 64, total: SIZE },
    ],
    [
      "counts each range that lands",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "progress", bytes: 32 },
        { kind: "progress", bytes: 32 },
      ],
      { state: "running", done: 64, total: SIZE },
    ],
    [
      "ends done",
      [{ kind: "start", done: 0, total: SIZE }, { kind: "finish" }],
      { state: "done", total: SIZE },
    ],
    [
      "stops with its reason",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "fail", reason: "offline" },
      ],
      { state: "failed", reason: "offline" },
    ],
    [
      "stops before it starts",
      [{ kind: "fail", reason: "signed-out" }],
      { state: "failed", reason: "signed-out" },
    ],
    [
      "is cancelled while it waits",
      [{ kind: "cancel" }],
      { state: "cancelled" },
    ],
    [
      "stays done after a late cancel",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "finish" },
        { kind: "cancel" },
      ],
      { state: "done", total: SIZE },
    ],
    [
      "stays cancelled when a range lands after the cancel",
      [
        { kind: "start", done: 0, total: SIZE },
        { kind: "cancel" },
        { kind: "progress", bytes: 32 },
        { kind: "finish" },
      ],
      { state: "cancelled" },
    ],
    ["finishes only once it runs", [{ kind: "finish" }], QUEUED],
  ])("%s", (_, events, expected) => {
    expect(run(events)).toEqual(expected);
  });

  it("gives the item the state of its files together", () => {
    const running: FileDownload = { state: "running", done: 10, total: 100 };
    const done: FileDownload = { state: "done", total: 50 };
    const failed: FileDownload = { state: "failed", reason: "not-in-source" };
    expect([
      itemKeep([done, running, QUEUED]),
      itemKeep([done, failed]),
      itemKeep([failed, { state: "cancelled" }]),
      itemKeep([done, done]),
      itemKeep([]),
    ]).toEqual([
      { state: "running", done: 60, total: 150 },
      { state: "failed", reason: "not-in-source" },
      { state: "cancelled" },
      { state: "done", files: 2 },
      { state: "done", files: 0 },
    ]);
  });
});

describe("the ranges a download reads", () => {
  it("are the parts the store lacks, in pieces of at most the range size, in file order", () => {
    expect(rangesToKeep(presence([0, 40], [100, 110]), 200, 32)).toEqual([
      { start: 40, end: 72 },
      { start: 72, end: 100 },
      { start: 110, end: 142 },
      { start: 142, end: 174 },
      { start: 174, end: 200 },
    ]);
    expect(rangesToKeep(presence([0, 200]), 200, 32)).toEqual([]);
  });
});
