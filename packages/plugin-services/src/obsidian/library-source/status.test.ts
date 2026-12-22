import { expect, it } from "vitest";

import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { OnlineLibraryStatus } from "./status.ts";
import { fileProblemKeepsLibrary, isProblem, syncPhaseOf } from "./status.ts";

const WAIT = Temporal.Instant.from("2026-11-20T09:31:00Z");

const sync = (patch: Partial<WebSyncStatus> = {}): WebSyncStatus => ({
  state: "ready",
  syncing: false,
  syncId: null,
  waitingForReaders: false,
  problem: null,
  progress: null,
  zoteroLocale: "en-US",
  unconsentedUserID: null,
  libraries: [],
  ...patch,
});

const running = (patch: Partial<WebSyncStatus> = {}): OnlineLibraryStatus => ({
  kind: "running",
  sync: sync(patch),
  account: null,
  serverSchemaVersion: null,
});

it("gives the phase of a sync: the apply and its wait over a wait that Zotero asked for, that wait over the download", () => {
  const download = { phase: "download", done: 50, total: 1200 } as const;
  expect(
    [
      sync({ progress: download }),
      sync({ syncing: true }),
      sync({ syncing: true, progress: download }),
      sync({ syncing: true, progress: download, rateWaitUntil: WAIT }),
      sync({
        syncing: true,
        rateWaitUntil: WAIT,
        progress: { phase: "apply", done: 300, total: 1200 },
      }),
      sync({
        syncing: true,
        rateWaitUntil: WAIT,
        progress: { phase: "waiting" },
      }),
    ].map(syncPhaseOf),
  ).toEqual([
    null,
    { kind: "starting" },
    { kind: "download", done: 50, total: 1200 },
    { kind: "rate-wait", until: WAIT },
    { kind: "apply", done: 300, total: 1200 },
    { kind: "waiting" },
  ]);
});

it("marks a stopped sync as no problem, and a failed one or a problem of the replica file as a problem", () => {
  const fileProblem = {
    _tag: "storage",
    reason: "failed",
    message: "",
  } as const;
  expect(
    [
      running({ problem: { _tag: "stopped", message: "" } }),
      running({ problem: { _tag: "network", message: "" } }),
      running({ problem: { _tag: "stopped", message: "" }, fileProblem }),
      running({
        syncing: true,
        problem: { _tag: "network", message: "" },
      }),
    ].map(isProblem),
  ).toEqual([false, true, true, false]);
});

it("says that the synced library stays for a problem of the replica file only after the first commit", () => {
  const full = { _tag: "storage", reason: "full", message: "" } as const;
  const committed = sync({
    libraries: [
      {
        library: { type: "user", id: 42 },
        committedVersion: 10,
        lastSync: WAIT,
        retained: { deferred: 0, skipped: 0 },
      },
    ],
  });
  expect([
    fileProblemKeepsLibrary(sync(), full),
    fileProblemKeepsLibrary(committed, full),
  ]).toEqual([false, true]);
});
