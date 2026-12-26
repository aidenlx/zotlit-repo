import type { Copy, ReplicaStatus, SyncCommand } from "#interface.ts";
import type {
  Lifecycle,
  LifecycleEffect,
  LifecycleEvent,
  Outcome,
  Saved,
} from "#lifecycle.ts";
import { Redacted } from "effect";
import { describe, expect, test } from "vitest";

import {
  COPY_LOST,
  OUTDATED,
  STOPPED,
  start,
  statusOf,
  step,
} from "#lifecycle.ts";

type Life = Lifecycle<string>;
type Effects = readonly LifecycleEffect<string>[];

const FIRST: SyncCommand = { userID: 7, apiKey: Redacted.make("first key") };
const SECOND: SyncCommand = {
  userID: 7,
  apiKey: Redacted.make("second key"),
};
const STAMP = 1234;
const COPY: Copy = {
  libraries: [{ library: { type: "user", id: 7 }, version: 12 }],
  syncedAt: "2026-12-01T00:00:00Z",
  stamp: STAMP,
};
const EARLIER_FORMAT: Copy = { ...COPY, stamp: STAMP + 1 };
const READY: Outcome = { state: "ready", copy: COPY };
const REFUSED: Outcome = { state: "refused", reason: "Forbidden", copy: COPY };

const idle: Life = { phase: "idle", lastOutcome: READY };
const waiting: Life = {
  phase: "waiting",
  lastOutcome: READY,
  wakeup: { type: "start-sync", request: FIRST },
};
const syncing: Life = {
  phase: "syncing",
  lastOutcome: READY,
  alarmWaiter: "alarm",
};
const between: Life = {
  phase: "waiting",
  lastOutcome: READY,
  wakeup: { type: "open-slice" },
};
const indexWaiting: Life = {
  phase: "waiting",
  lastOutcome: READY,
  wakeup: { type: "index-pdf-texts" },
};
const indexing: Life = {
  phase: "indexing",
  lastOutcome: READY,
  alarmWaiter: "alarm",
  textCameLater: false,
};
const stopping: Life = {
  phase: "stopping",
  syncAfterErase: null,
  waiters: ["erase"],
};
const erasing: Life = {
  phase: "erasing",
  syncAfterErase: FIRST,
  waiters: ["erase", "sync"],
};

const save = (outcome: Outcome | null, started: boolean) =>
  ({ type: "save", saved: { outcome, started } }) as const;
const answer = (...waiters: string[]) => ({ type: "answer", waiters }) as const;
const SET_ALARM = { type: "set-alarm" } as const;
const OPEN_SLICE = { type: "open-slice" } as const;
const CLOSE_SOURCE = { type: "close-source" } as const;
const STOP_SYNC = { type: "stop-sync" } as const;
const DELETE_ALL = { type: "delete-all" } as const;
const CHECK_COPY = { type: "check-copy" } as const;
const MATCH_PDF_TEXTS = { type: "match-pdf-texts" } as const;
const INDEX_PDF_TEXTS = { type: "index-pdf-texts" } as const;
const STOPPED_WITH_COPY: Outcome = {
  state: "failed",
  reason: STOPPED,
  copy: COPY,
};
const STOPPED_NO_COPY: Outcome = {
  state: "failed",
  reason: STOPPED,
  copy: null,
};
const copyLost: LifecycleEvent<string> = { type: "copy-lost" };

const sync: LifecycleEvent<string> = {
  type: "sync",
  request: SECOND,
  waiter: "later sync",
};
const erase: LifecycleEvent<string> = { type: "erase", waiter: "later erase" };
const alarm: LifecycleEvent<string> = { type: "alarm", waiter: "later alarm" };
const synced: LifecycleEvent<string> = { type: "synced", outcome: REFUSED };
const sliced: LifecycleEvent<string> = { type: "sliced" };
const erased: LifecycleEvent<string> = { type: "erased" };
const indexDue: LifecycleEvent<string> = { type: "index-due" };

interface Row {
  readonly name: string;
  readonly life: Life;
  readonly event: LifecycleEvent<string>;
  readonly next: Life;
  readonly effects: Effects;
}
const rows = (
  table: readonly [string, Life, LifecycleEvent<string>, Life, Effects][],
): Row[] =>
  table.map(([name, life, event, next, effects]) => ({
    name,
    life,
    event,
    next,
    effects,
  }));

interface StartRow {
  readonly name: string;
  readonly saved: Saved;
  readonly life: Life;
  readonly effects: Effects;
}
const startRows = (
  table: readonly [string, Saved, Life, Effects][],
): StartRow[] =>
  table.map(([name, saved, life, effects]) => ({ name, saved, life, effects }));

describe("the lifecycle of a Replica", () => {
  test.each<Row>(
    rows([
      [
        "idle, sync: save the request, set the alarm, answer",
        idle,
        sync,
        {
          phase: "waiting",
          lastOutcome: READY,
          wakeup: { type: "start-sync", request: SECOND },
        },
        [save(READY, true), SET_ALARM, answer("later sync")],
      ],
      ["waiting, sync: join", waiting, sync, waiting, [answer("later sync")]],
      ["syncing, sync: join", syncing, sync, syncing, [answer("later sync")]],
      [
        "stopping, sync: start after the erase",
        stopping,
        sync,
        {
          phase: "stopping",
          syncAfterErase: SECOND,
          waiters: ["erase", "later sync"],
        },
        [],
      ],
      [
        "erasing, sync: join the sync that starts after the erase",
        erasing,
        sync,
        {
          phase: "erasing",
          syncAfterErase: FIRST,
          waiters: ["erase", "sync", "later sync"],
        },
        [],
      ],
      [
        "idle, erase: close the reads, then remove each row",
        idle,
        erase,
        { phase: "erasing", syncAfterErase: null, waiters: ["later erase"] },
        [CLOSE_SOURCE, DELETE_ALL],
      ],
      [
        "waiting, erase: the sync does not start",
        waiting,
        erase,
        { phase: "erasing", syncAfterErase: null, waiters: ["later erase"] },
        [CLOSE_SOURCE, DELETE_ALL],
      ],
      [
        "waiting for a first sync, erase: the sync does not start",
        { ...waiting, lastOutcome: null },
        erase,
        { phase: "erasing", syncAfterErase: null, waiters: ["later erase"] },
        [CLOSE_SOURCE, DELETE_ALL],
      ],
      [
        "syncing, erase: stop the sync",
        syncing,
        erase,
        {
          phase: "stopping",
          syncAfterErase: null,
          waiters: ["alarm", "later erase"],
        },
        [STOP_SYNC],
      ],
      [
        "stopping, erase: join",
        stopping,
        erase,
        {
          phase: "stopping",
          syncAfterErase: null,
          waiters: ["erase", "later erase"],
        },
        [],
      ],
      [
        "erasing, erase: join, and the sync asked for before does not start",
        erasing,
        erase,
        {
          phase: "erasing",
          syncAfterErase: null,
          waiters: ["erase", "sync", "later erase"],
        },
        [],
      ],
      [
        "idle with no copy, alarm: nothing to do",
        { ...idle, lastOutcome: null },
        alarm,
        { ...idle, lastOutcome: null },
        [answer("later alarm")],
      ],
      [
        "idle, alarm: the slice of the index that a stop of the object ended",
        idle,
        alarm,
        { ...indexing, alarmWaiter: "later alarm" },
        [INDEX_PDF_TEXTS],
      ],
      [
        "idle, index due: set the alarm of the first slice, and save nothing",
        idle,
        indexDue,
        indexWaiting,
        [SET_ALARM, answer()],
      ],
      [
        "idle with no copy, index due: the next sync indexes the texts",
        { ...idle, lastOutcome: null },
        indexDue,
        { ...idle, lastOutcome: null },
        [],
      ],
      ["syncing, index due", syncing, indexDue, syncing, []],
      [
        "waiting for an index slice, alarm: open it",
        indexWaiting,
        alarm,
        { ...indexing, alarmWaiter: "later alarm" },
        [INDEX_PDF_TEXTS],
      ],
      [
        "waiting for an index slice, sync: the alarm starts the sync",
        indexWaiting,
        sync,
        { ...waiting, wakeup: { type: "start-sync", request: SECOND } },
        [save(READY, true), SET_ALARM, answer("later sync")],
      ],
      [
        "indexing, sync: the slice ends, and the next alarm starts the sync",
        indexing,
        sync,
        { ...waiting, wakeup: { type: "start-sync", request: SECOND } },
        [save(READY, true), SET_ALARM, answer("alarm", "later sync")],
      ],
      [
        "indexing, erase: remove each row, then answer the alarm too",
        indexing,
        erase,
        {
          phase: "erasing",
          syncAfterErase: null,
          waiters: ["alarm", "later erase"],
        },
        [CLOSE_SOURCE, DELETE_ALL],
      ],
      [
        "indexing, indexed a part: set the alarm of the next slice, then answer the alarm",
        indexing,
        { type: "indexed", isComplete: false },
        indexWaiting,
        [SET_ALARM, answer("alarm")],
      ],
      [
        "indexing, indexed all: answer the alarm",
        indexing,
        { type: "indexed", isComplete: true },
        idle,
        [answer("alarm")],
      ],
      [
        "indexing, index due: one more slice after this one",
        indexing,
        indexDue,
        { ...indexing, textCameLater: true },
        [],
      ],
      [
        "indexing with a text that came later, indexed all: open one more slice",
        { ...indexing, textCameLater: true },
        { type: "indexed", isComplete: true },
        indexWaiting,
        [SET_ALARM, answer("alarm")],
      ],
      [
        "waiting for a sync, indexed by a slice that the sync ended",
        waiting,
        { type: "indexed", isComplete: true },
        waiting,
        [],
      ],
      [
        "waiting, alarm: start the sync",
        waiting,
        alarm,
        { phase: "syncing", lastOutcome: READY, alarmWaiter: "later alarm" },
        [{ type: "start-sync", request: FIRST, before: COPY }],
      ],
      [
        "waiting for a first sync, alarm: start it with no copy",
        { ...waiting, lastOutcome: null },
        alarm,
        { phase: "syncing", lastOutcome: null, alarmWaiter: "later alarm" },
        [{ type: "start-sync", request: FIRST, before: null }],
      ],
      ["syncing, alarm", syncing, alarm, syncing, [answer("later alarm")]],
      ["stopping, alarm", stopping, alarm, stopping, [answer("later alarm")]],
      ["erasing, alarm", erasing, alarm, erasing, [answer("later alarm")]],
      [
        "syncing between two slices, alarm: open the next slice",
        between,
        alarm,
        { ...syncing, alarmWaiter: "later alarm" },
        [OPEN_SLICE],
      ],
      [
        "syncing, sliced: set the alarm of the next slice, then answer the alarm",
        syncing,
        sliced,
        between,
        [SET_ALARM, answer("alarm")],
      ],
      ["idle, sliced", idle, sliced, idle, []],
      ["stopping, sliced", stopping, sliced, stopping, []],
      [
        "syncing between two slices, sync: join",
        between,
        sync,
        between,
        [answer("later sync")],
      ],
      [
        "syncing between two slices, erase: stop the sync",
        between,
        erase,
        { phase: "stopping", syncAfterErase: null, waiters: ["later erase"] },
        [STOP_SYNC],
      ],
      [
        "a first sync between two slices, erase: stop the sync",
        { ...between, lastOutcome: null },
        erase,
        { phase: "stopping", syncAfterErase: null, waiters: ["later erase"] },
        [STOP_SYNC],
      ],
      [
        "syncing between two slices, synced: save the outcome, close the source of the sync and match the PDF texts",
        between,
        synced,
        { phase: "idle", lastOutcome: REFUSED },
        [save(REFUSED, false), CLOSE_SOURCE, MATCH_PDF_TEXTS, answer()],
      ],
      ["idle, synced", idle, synced, idle, []],
      [
        "syncing, synced: save the outcome, close the source of the sync, match the PDF texts, answer the alarm",
        syncing,
        synced,
        { phase: "idle", lastOutcome: REFUSED },
        [save(REFUSED, false), CLOSE_SOURCE, MATCH_PDF_TEXTS, answer("alarm")],
      ],
      [
        "stopping, synced: drop the outcome and remove each row",
        stopping,
        synced,
        { phase: "erasing", syncAfterErase: null, waiters: ["erase"] },
        [DELETE_ALL],
      ],
      ["stopping, erased", stopping, erased, stopping, []],
      [
        "erasing, erased: no copy, answer each caller",
        { phase: "erasing", syncAfterErase: null, waiters: ["erase", "sync"] },
        erased,
        { phase: "idle", lastOutcome: null },
        [answer("erase", "sync")],
      ],
      [
        "erasing with a sync asked for, erased: start it, then answer each caller",
        erasing,
        erased,
        { ...waiting, lastOutcome: null },
        [save(null, true), SET_ALARM, answer("erase", "sync")],
      ],
    ]),
  )("$name", ({ life, event, next, effects }) => {
    expect(step(life, event)).toEqual({ life: next, effects });
  });

  test.each<Row>(
    rows([
      [
        "idle after a stop, copy-lost: save no copy",
        { phase: "idle", lastOutcome: STOPPED_WITH_COPY },
        copyLost,
        { phase: "idle", lastOutcome: STOPPED_NO_COPY },
        [save(STOPPED_NO_COPY, false)],
      ],
      [
        "waiting after a stop, copy-lost: save no copy, keep the request",
        { ...waiting, lastOutcome: STOPPED_WITH_COPY },
        copyLost,
        { ...waiting, lastOutcome: STOPPED_NO_COPY },
        [save(STOPPED_NO_COPY, true)],
      ],
      [
        "syncing after a stop, copy-lost: save no copy",
        {
          phase: "syncing",
          lastOutcome: STOPPED_WITH_COPY,
          alarmWaiter: "alarm",
        },
        copyLost,
        {
          phase: "syncing",
          lastOutcome: STOPPED_NO_COPY,
          alarmWaiter: "alarm",
        },
        [save(STOPPED_NO_COPY, true)],
      ],
      [
        "idle after a sync that ended ready, copy-lost: save a failure with no copy",
        idle,
        copyLost,
        {
          phase: "idle",
          lastOutcome: { state: "failed", reason: COPY_LOST, copy: null },
        },
        [save({ state: "failed", reason: COPY_LOST, copy: null }, false)],
      ],
      [
        "syncing after a sync that ended ready, copy-lost: save a failure with no copy, keep the sync",
        syncing,
        copyLost,
        {
          phase: "syncing",
          lastOutcome: { state: "failed", reason: COPY_LOST, copy: null },
          alarmWaiter: "alarm",
        },
        [save({ state: "failed", reason: COPY_LOST, copy: null }, true)],
      ],
      [
        "indexing, copy-lost: save a failure with no copy and no sync",
        indexing,
        copyLost,
        {
          ...indexing,
          lastOutcome: { state: "failed", reason: COPY_LOST, copy: null },
        },
        [save({ state: "failed", reason: COPY_LOST, copy: null }, false)],
      ],
      [
        "idle with no copy, copy-lost: nothing",
        { phase: "idle", lastOutcome: STOPPED_NO_COPY },
        copyLost,
        { phase: "idle", lastOutcome: STOPPED_NO_COPY },
        [],
      ],
      [
        "idle and outdated, copy-lost: nothing",
        { phase: "idle", lastOutcome: OUTDATED },
        copyLost,
        { phase: "idle", lastOutcome: OUTDATED },
        [],
      ],
      ["stopping, copy-lost: nothing", stopping, copyLost, stopping, []],
      ["erasing, copy-lost: nothing", erasing, copyLost, erasing, []],
    ]),
  )("$name", ({ life, event, next, effects }) => {
    expect(step(life, event)).toEqual({ life: next, effects });
  });

  test.each<StartRow>(
    startRows([
      [
        "no sync ran",
        { outcome: null, started: false },
        { phase: "idle", lastOutcome: null },
        [],
      ],
      [
        "the last sync ended",
        { outcome: REFUSED, started: false },
        { phase: "idle", lastOutcome: REFUSED },
        [],
      ],
      [
        "a later sync stopped with the object",
        { outcome: READY, started: true },
        {
          phase: "idle",
          lastOutcome: { state: "failed", reason: STOPPED, copy: COPY },
        },
        [
          save({ state: "failed", reason: STOPPED, copy: COPY }, false),
          CHECK_COPY,
        ],
      ],
      [
        "a first sync stopped with the object",
        { outcome: null, started: true },
        {
          phase: "idle",
          lastOutcome: { state: "failed", reason: STOPPED, copy: null },
        },
        [save({ state: "failed", reason: STOPPED, copy: null }, false)],
      ],
      [
        "the copy has the format of another build",
        { outcome: { state: "ready", copy: EARLIER_FORMAT }, started: false },
        { phase: "idle", lastOutcome: OUTDATED },
        [],
      ],
      [
        "the last sync failed and kept a copy of the format of another build",
        {
          outcome: {
            state: "failed",
            reason: "Bad Request",
            copy: EARLIER_FORMAT,
          },
          started: false,
        },
        { phase: "idle", lastOutcome: OUTDATED },
        [],
      ],
      [
        "a later sync of another build stopped with the object",
        { outcome: { state: "ready", copy: EARLIER_FORMAT }, started: true },
        { phase: "idle", lastOutcome: OUTDATED },
        [save(OUTDATED, false)],
      ],
    ]),
  )("start when $name", ({ saved, life, effects }) => {
    expect(start<string>(saved, STAMP)).toEqual({ life, effects });
  });

  test("an outdated object syncs with no copy", () => {
    expect(step({ ...waiting, lastOutcome: OUTDATED }, alarm)).toEqual({
      life: {
        phase: "syncing",
        lastOutcome: OUTDATED,
        alarmWaiter: "later alarm",
      },
      effects: [{ type: "start-sync", request: FIRST, before: null }],
    });
  });

  test.each<[Life, ReplicaStatus]>([
    [{ phase: "idle", lastOutcome: null }, { state: "never-synced" }],
    [idle, READY],
    [{ phase: "idle", lastOutcome: OUTDATED }, OUTDATED],
    [
      { ...waiting, lastOutcome: OUTDATED },
      { state: "syncing", progress: null, copy: null },
    ],
    [waiting, { state: "syncing", progress: null, copy: COPY }],
    [
      { phase: "syncing", lastOutcome: null, alarmWaiter: "alarm" },
      { state: "syncing", progress: null, copy: null },
    ],
    [between, { state: "syncing", progress: null, copy: COPY }],
    [stopping, { state: "never-synced" }],
    [erasing, { state: "never-synced" }],
  ])("status of %j", (life, status) => {
    expect(statusOf(life)).toEqual(status);
  });
});
