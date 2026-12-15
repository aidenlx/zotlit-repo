import { expect, it } from "@effect/vitest";
import { DateTime, Effect, Layer, SubscriptionRef } from "effect";
import { describe } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import type {
  WebSyncProblem,
  WebSyncStatus,
} from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type {
  LibrarySourceView,
  OnlineLibraryStatus,
  SyncStop,
} from "./status.ts";
import { formatSyncTime, statusText, viewOf } from "./status.ts";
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

const action = (status: OnlineLibraryStatus, removal = false): SyncActionView =>
  syncActionOf(
    viewOf({ selected: "web-api", status, replace: null, removal }),
    time,
  );

const expected = (
  status: OnlineLibraryStatus,
  view: Omit<SyncActionView, "status" | "title"> & { title?: string },
): SyncActionView => ({
  title: m.library_view_sync_action(),
  status: statusText(status, time),
  ...view,
});

describe("the sync action of the Library View", () => {
  it.each<
    [
      string,
      OnlineLibraryStatus,
      Omit<SyncActionView, "status" | "title"> & { title?: string },
    ]
  >([
    [
      "no key: the action opens the settings to add one",
      { kind: "no-key" },
      {
        title: m.library_view_sync_add_key(),
        tap: "open-settings",
        running: false,
        problem: false,
        stop: false,
      },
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
      "no Resource Pack",
      { kind: "pack", refusal: { kind: "pack-absent" } },
      { tap: "sync", running: false, problem: true, stop: false },
    ],
    [
      "an unreadable Worker",
      { kind: "code-unreadable" },
      { tap: "sync", running: false, problem: true, stop: false },
    ],
    [
      "a device record that did not save",
      { kind: "device-record", message: "The device record did not save." },
      { tap: "sync", running: false, problem: true, stop: false },
    ],
    [
      "idle and up to date",
      running(synced),
      { tap: "sync", running: false, problem: false, stop: false },
    ],
    [
      "idle and never synced",
      running(),
      { tap: "sync", running: false, problem: false, stop: false },
    ],
    [
      "downloading",
      syncing({ phase: "download", done: 50, total: 1200 }),
      { tap: null, running: true, problem: false, stop: true },
    ],
    [
      "applying",
      syncing({ phase: "apply", done: 300, total: 1200 }),
      { tap: null, running: true, problem: false, stop: false },
    ],
    [
      "waiting out a rate limit",
      syncing(
        { phase: "download", done: 50, total: 1200 },
        {
          rateWaitUntil: toInstant(DateTime.makeUnsafe("2026-11-20T09:31:00Z")),
        },
      ),
      { tap: null, running: true, problem: false, stop: true },
    ],
    [
      "idle after a network problem",
      running({ ...synced, problem: { _tag: "network", message: "" } }),
      { tap: "sync", running: false, problem: true, stop: false },
    ],
    [
      "idle after Zotero refused the key: the action opens the settings to check it",
      running({ problem: { _tag: "key-invalid", message: "" } }),
      {
        title: m.library_view_sync_check_key(),
        tap: "open-settings",
        running: false,
        problem: true,
        stop: false,
      },
    ],
  ])("%s", (_name, status, view) => {
    expect(action(status)).toEqual(expected(status, view));
  });

  it("is disabled while the removal of the data waits", () => {
    expect(action(running(synced), true)).toEqual(
      expected(running(synced), {
        tap: null,
        running: false,
        problem: false,
        stop: false,
      }),
    );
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
    { name: "a download", offered: true, status: download },
    {
      name: "a download that has not counted every library",
      offered: true,
      status: syncing({ phase: "download", done: 50, total: null }),
    },
    {
      name: "a wait for a rate limit",
      offered: true,
      status: syncing(
        { phase: "download", done: 50, total: 1200 },
        {
          rateWaitUntil: toInstant(DateTime.makeUnsafe("2026-11-20T09:31:00Z")),
        },
      ),
    },
    {
      name: "a download after a stop that failed",
      offered: true,
      status: download,
      stop: stopAt("failed"),
    },
    {
      name: "a download after the stop was asked",
      offered: false,
      status: download,
      stop: stopAt("requested"),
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
      name: "a wait for a running task",
      offered: false,
      status: syncing({ phase: "waiting" }),
    },
    {
      name: "an update",
      offered: false,
      status: syncing({ phase: "apply", done: 300, total: 1200 }),
    },
    { name: "an idle library", offered: false, status: running(synced) },
    {
      name: "the start of the online library",
      offered: false,
      status: { kind: "starting" },
    },
  ])("$name: offered is $offered", ({ offered, status, stop = null }) => {
    const view = viewOf({
      selected: "web-api",
      status,
      replace: null,
      removal: false,
      stop,
    });
    expect(syncActionOf(view, time)).toMatchObject({ stop: offered });
  });
});

const idle = viewOf({
  selected: "web-api",
  status: running(synced),
  replace: null,
  removal: false,
});

const idleAfter = (problem: WebSyncProblem): LibrarySourceView =>
  viewOf({
    selected: "web-api",
    status: running({ ...synced, problem }),
    replace: null,
    removal: false,
  });

const afterNetworkProblem = idleAfter({ _tag: "network", message: "" });
const afterKeyRefused = idleAfter({ _tag: "key-invalid", message: "" });

const syncWith = Effect.fn("syncWith")(function* (
  syncNow: LibrarySource["Service"]["syncNow"],
  after = idle,
) {
  const notifier = testNotifier();
  const ref = yield* SubscriptionRef.make<LibrarySourceView>(idle);
  yield* syncOnlineLibrary.pipe(
    Effect.provide(
      Layer.merge(
        notifier.layer,
        Layer.succeed(
          LibrarySource,
          stubService<LibrarySource["Service"]>("LibrarySource", {
            syncNow: Effect.ensuring(syncNow, SubscriptionRef.set(ref, after)),
            view: SubscriptionRef.get(ref),
          }),
        ),
      ),
    ),
  );
  return notifier.notices.flatMap((notice) =>
    notice.messages.map((message) => noticeText(message)),
  );
});

describe("Sync now of the online library", () => {
  it.effect("reports a sync that ends up to date", () =>
    Effect.gen(function* () {
      const notices = yield* syncWith(Effect.void);
      expect(notices).toEqual([m.notice_online_synced()]);
    }),
  );

  const failed = Effect.fail(DbUnavailable.make({ message: "Refused" }));

  it.effect.each<
    [string, LibrarySource["Service"]["syncNow"], LibrarySourceView]
  >([
    ["a network problem", Effect.void, afterNetworkProblem],
    ["a network problem after a failed sync", failed, afterNetworkProblem],
    ["a refused key", Effect.void, afterKeyRefused],
    ["a refused key after a failed sync", failed, afterKeyRefused],
  ])(
    "reports the words of the status for a sync that ends with %s",
    ([, syncNow, after]) =>
      Effect.gen(function* () {
        const notices = yield* syncWith(syncNow, after);
        expect(notices).toEqual([statusText(after.status, formatSyncTime)]);
      }),
  );

  it.effect("reports a sync that failed", () =>
    Effect.gen(function* () {
      const notices = yield* syncWith(
        Effect.fail(DbUnavailable.make({ message: "The worker is gone" })),
      );
      expect(notices).toEqual([m.notice_online_sync_failed()]);
    }),
  );

  it.effect("reports nothing for a sync that the user stopped", () =>
    Effect.gen(function* () {
      const notices = yield* syncWith(Effect.fail(UserCancelled.make()));
      expect(notices).toEqual([]);
    }),
  );
});
