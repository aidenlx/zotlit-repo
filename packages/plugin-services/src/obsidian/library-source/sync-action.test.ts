import { expect, it } from "@effect/vitest";
import { DateTime, Effect, Layer, SubscriptionRef } from "effect";
import { describe } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type {
  LibrarySourceView,
  OnlineLibraryStatus,
  SyncStop,
} from "./status.ts";
import { formatSyncTime, viewOf } from "./status.ts";
import type { SyncActionView } from "./sync-action.ts";
import { syncActionOf, syncOnlineLibrary } from "./sync-action.ts";
import { LibrarySource } from "./tag.ts";

const LAST = toInstant(DateTime.makeUnsafe("2026-11-20T09:30:00Z"));
const time = formatSyncTime;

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
  groupVersions: {},
  ...patch,
});

const synced = {
  libraries: [
    {
      library: { type: "user", id: 42 },
      committedVersion: 10,
      lastSync: LAST,
      retained: { deferred: 0, skipped: 0 },
    },
  ],
} as const;

const running = (patch: Partial<WebSyncStatus> = {}): OnlineLibraryStatus => ({
  kind: "running",
  sync: sync(patch),
  account: null,
  serverSchemaVersion: null,
});

const syncing = (progress: WebSyncStatus["progress"], patch = {}) =>
  running({ ...synced, syncing: true, syncId: 3, progress, ...patch });

const action = (status: OnlineLibraryStatus, removal = false) => {
  const { tap, running, problem, stop } = syncActionOf(
    viewOf({ selected: "web-api", status, replace: null, removal }),
    time,
  );
  return { tap, running, problem, stop };
};

describe("the sync action of the Library View", () => {
  it.each<
    [
      string,
      OnlineLibraryStatus,
      Pick<SyncActionView, "tap" | "running" | "problem" | "stop">,
    ]
  >([
    [
      "signed out: the action opens the settings to sign in",
      { kind: "no-key", signIn: true },
      { tap: "open-settings", running: false, problem: false, stop: false },
    ],
    [
      "no key: the action opens the key to add one",
      { kind: "no-key" },
      { tap: "open-key", running: false, problem: false, stop: false },
    ],
    [
      "starting",
      { kind: "starting" },
      { tap: null, running: true, problem: false, stop: false },
    ],
    [
      "stopped",
      { kind: "stopped" },
      { tap: "sync", running: false, problem: true, stop: false },
    ],
    [
      "idle and up to date",
      running(synced),
      { tap: "sync", running: false, problem: false, stop: false },
    ],
    [
      "applying",
      syncing({ phase: "apply", done: 300, total: 1200 }),
      { tap: null, running: true, problem: false, stop: false },
    ],
    [
      "downloading",
      syncing({ phase: "download", done: 50, total: 1200 }),
      { tap: null, running: true, problem: false, stop: true },
    ],
    [
      "idle after Zotero refused the key: the action opens the key to check it",
      running({ problem: { _tag: "key-invalid", message: "" } }),
      { tap: "open-key", running: false, problem: true, stop: false },
    ],
  ])("%s", (_name, status, view) => {
    expect(action(status)).toEqual(view);
  });

  it("is disabled while the removal of the data waits", () => {
    expect(action(running(synced), true)).toEqual({
      tap: null,
      running: false,
      problem: false,
      stop: false,
    });
  });
});

describe("Stop sync in the sync action of the Library View", () => {
  const download = syncing({ phase: "download", done: 50, total: 1200 });
  const stopAt = (state: SyncStop["state"]): SyncStop => ({ syncId: 3, state });

  it.each<{
    name: string;
    offered: boolean;
    status: OnlineLibraryStatus;
    stop?: SyncStop;
  }>([
    {
      name: "a sync before the download counts",
      offered: true,
      status: syncing(null),
    },
    {
      name: "a download after a stop that failed",
      offered: true,
      status: download,
      stop: stopAt("failed"),
    },
    {
      name: "a download that has not counted every library",
      offered: true,
      status: syncing({ phase: "download", done: 50, total: null }),
    },
    {
      name: "a download after the Worker confirmed the stop",
      offered: false,
      status: download,
      stop: stopAt("confirmed"),
    },
    {
      name: "a download after the Worker refused the stop",
      offered: false,
      status: download,
      stop: stopAt("refused"),
    },
    {
      name: "a download after the stop was asked",
      offered: false,
      status: download,
      stop: stopAt("requested"),
    },
    {
      name: "a wait for a running task",
      offered: false,
      status: syncing({ phase: "waiting" }),
    },
    {
      name: "an update",
      offered: false,
      status: syncing({ phase: "apply", done: 300, total: 1200 }),
    },
  ])("$name: offered is $offered", ({ offered, status, stop = null }) => {
    const view = viewOf({
      selected: "web-api",
      status,
      replace: null,
      removal: false,
      stop,
    });
    expect(syncActionOf(view, time).stop).toBe(offered);
  });
});

const idle = viewOf({
  selected: "web-api",
  status: running(synced),
  replace: null,
  removal: false,
});

it.effect(
  "Sync now of the online library reports nothing for a sync that the user stopped",
  () =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const ref = yield* SubscriptionRef.make<LibrarySourceView>(idle);
      yield* syncOnlineLibrary.pipe(
        Effect.provide(
          Layer.merge(
            notifier.layer,
            Layer.succeed(
              LibrarySource,
              stubService<LibrarySource["Service"]>("LibrarySource", {
                syncNow: Effect.fail(UserCancelled.make()),
                view: SubscriptionRef.get(ref),
              }),
            ),
          ),
        ),
      );
      expect(notifier.notices).toEqual([]);
    }),
);
