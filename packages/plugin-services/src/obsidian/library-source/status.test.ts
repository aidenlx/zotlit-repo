import { expect, it } from "vitest";

import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { OnlineLibraryStatus } from "./status.ts";
import {
  accessProblemText,
  accountStepOf,
  deviceKeyRefused,
  fileProblemKeepsLibrary,
  isProblem,
  syncPhaseOf,
} from "./status.ts";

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

const running = (patch: Partial<WebSyncStatus> = {}) => ({
  kind: "running" as const,
  sync: sync(patch),
  account: null,
  serverSchemaVersion: null,
});

it.each<
  [
    string,
    OnlineLibraryStatus,
    [ReturnType<typeof accountStepOf>, keyRefused: boolean, blocked: boolean],
  ]
>([
  ["signed out", { kind: "no-key", signIn: true }, ["sign-in", false, true]],
  ["a chosen key that is gone", { kind: "no-key" }, [null, false, true]],
  [
    "Zotero not connected, before the first sync",
    { kind: "no-account-key", state: { kind: "not-connected" } },
    ["connect", false, true],
  ],
  [
    "a connection that Zotero refuses, with a stored library",
    { ...running(), withoutKey: { kind: "refused" }, fromAccount: true },
    ["connect", false, true],
  ],
  [
    "no network, with a stored library",
    {
      ...running(),
      withoutKey: { kind: "unavailable", reason: { kind: "offline" } },
      fromAccount: true,
    },
    [null, false, false],
  ],
  [
    "a connection with no access to the library",
    {
      ...running({ problem: { _tag: "no-access", message: "" } }),
      fromAccount: true,
    },
    ["connect", false, true],
  ],
  [
    "a chosen key that Zotero refuses",
    running({ problem: { _tag: "key-invalid", message: "" } }),
    [null, true, true],
  ],
  [
    "a refused connection that ZotLit Cloud cannot renew now",
    {
      ...running({ problem: { _tag: "key-invalid", message: "" } }),
      withoutKey: { kind: "unavailable", reason: { kind: "offline" } },
      fromAccount: true,
    },
    ["connect", false, true],
  ],
  [
    "a sync that Zotero does not answer",
    running({ problem: { _tag: "network", message: "" } }),
    [null, false, false],
  ],
  [
    "a library of another Zotero user",
    { kind: "other-user", accountUserID: 99 },
    [null, false, true],
  ],
  [
    "no Resource Pack",
    { kind: "pack", refusal: { kind: "pack-absent" } },
    [null, false, true],
  ],
  ["connected", { ...running(), fromAccount: true }, [null, false, false]],
])(
  "gives the next step of the account, the key to check, and whether a problem blocks editing: %s",
  (_name, status, expected) => {
    expect([
      accountStepOf(status),
      deviceKeyRefused(status),
      accessProblemText(status) !== null,
    ]).toEqual(expected);
  },
);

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
