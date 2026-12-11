import type { Copy, ReplicaStatus, SyncRequest } from "./interface.ts";

/** The end of a sync, as `status()` gives it and `replica_state` stores it. */
export type Outcome = Extract<
  ReplicaStatus,
  { readonly state: "ready" | "refused" | "failed" }
>;

/** The row of `replica_state`: the outcome of the last sync that ended, and whether a sync was asked for and did not end. */
export interface Saved {
  readonly outcome: Outcome | null;
  readonly started: boolean;
}

/**
 * The lifecycle of one object, in memory. `last` is the outcome of the last sync that ended: reads see its copy.
 * `W` is a caller that waits for an answer: a call of `sync` or `erase`, or the alarm.
 */
export type Lifecycle<W> =
  /** No sync waits or runs, and no erase runs. */
  | { readonly phase: "idle"; readonly last: Outcome | null }
  /** A sync waits for its alarm. */
  | {
      readonly phase: "waiting";
      readonly last: Outcome | null;
      readonly request: SyncRequest;
    }
  /** A sync runs. The alarm waits for its end. */
  | {
      readonly phase: "syncing";
      readonly last: Outcome | null;
      readonly alarm: W;
    }
  /** An erase stopped the sync that ran, and waits for its end. Then it removes each row, as `erasing`. */
  | {
      readonly phase: "stopping";
      readonly next: SyncRequest | null;
      readonly waiters: readonly W[];
    }
  /** An erase removes each row. `next` is a sync that a call asked for after the erase: it starts when the erase ends. `waiters` get their answers then. */
  | {
      readonly phase: "erasing";
      readonly next: SyncRequest | null;
      readonly waiters: readonly W[];
    };

export type LifecycleEvent<W> =
  | { readonly type: "sync"; readonly request: SyncRequest; readonly waiter: W }
  | { readonly type: "erase"; readonly waiter: W }
  | { readonly type: "alarm"; readonly waiter: W }
  | { readonly type: "synced"; readonly outcome: Outcome }
  | { readonly type: "erased" };

/** The work that a change of the lifecycle asks for. The object runs the effects one at a time, in order. */
export type LifecycleEffect<W> =
  | { readonly type: "save"; readonly saved: Saved }
  | { readonly type: "set-alarm" }
  /** Opens the source of the sync and starts it. Its end is the event `synced`. */
  | {
      readonly type: "start-sync";
      readonly request: SyncRequest;
      readonly before: Copy | null;
    }
  /** Closes the open source after its reads end. The source of a sync that runs stops it. */
  | { readonly type: "close-source" }
  /** Closes the copy and removes each row of the object. Its end is the event `erased`. */
  | { readonly type: "delete-all" }
  | { readonly type: "answer"; readonly waiters: readonly W[] };

export interface Step<W> {
  readonly life: Lifecycle<W>;
  readonly effects: readonly LifecycleEffect<W>[];
}

export const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";

const save = <W>(
  outcome: Outcome | null,
  started: boolean,
): LifecycleEffect<W> => ({
  type: "save",
  saved: { outcome, started },
});
const answer = <W>(...waiters: readonly W[]): LifecycleEffect<W> => ({
  type: "answer",
  waiters,
});
const SET_ALARM = { type: "set-alarm" } as const;
const CLOSE_SOURCE = { type: "close-source" } as const;
const DELETE_ALL = { type: "delete-all" } as const;

/** The lifecycle that the object starts with, from what it stored. A sync that was asked for and did not end stopped with the object. */
export function start<W>({ outcome, started }: Saved): Step<W> {
  if (!started) return { life: { phase: "idle", last: outcome }, effects: [] };
  const last: Outcome = {
    state: "failed",
    reason: STOPPED,
    copy: outcome?.copy ?? null,
  };
  return { life: { phase: "idle", last }, effects: [save(last, false)] };
}

/** The next lifecycle and the effects to run, for one event. An event that cannot come in a phase changes nothing. */
export function step<W>(life: Lifecycle<W>, event: LifecycleEvent<W>): Step<W> {
  switch (event.type) {
    case "sync":
      return onSync(life, event.request, event.waiter);
    case "erase":
      return onErase(life, event.waiter);
    case "alarm":
      return onAlarm(life, event.waiter);
    case "synced":
      return onSynced(life, event.outcome);
    case "erased":
      return onErased(life);
  }
}

function onSync<W>(
  life: Lifecycle<W>,
  request: SyncRequest,
  waiter: W,
): Step<W> {
  switch (life.phase) {
    case "idle":
      return {
        life: { phase: "waiting", last: life.last, request },
        effects: [save(life.last, true), SET_ALARM, answer(waiter)],
      };
    case "waiting":
    case "syncing":
      return { life, effects: [answer(waiter)] };
    case "stopping":
    case "erasing":
      return {
        life: {
          ...life,
          next: life.next ?? request,
          waiters: [...life.waiters, waiter],
        },
        effects: [],
      };
  }
}

function onErase<W>(life: Lifecycle<W>, waiter: W): Step<W> {
  switch (life.phase) {
    case "idle":
    case "waiting":
      return {
        life: { phase: "erasing", next: null, waiters: [waiter] },
        effects: [CLOSE_SOURCE, DELETE_ALL],
      };
    case "syncing":
      return {
        life: { phase: "stopping", next: null, waiters: [life.alarm, waiter] },
        effects: [CLOSE_SOURCE],
      };
    case "stopping":
    case "erasing":
      return {
        life: { ...life, next: null, waiters: [...life.waiters, waiter] },
        effects: [],
      };
  }
}

function onAlarm<W>(life: Lifecycle<W>, waiter: W): Step<W> {
  if (life.phase !== "waiting") return { life, effects: [answer(waiter)] };
  return {
    life: { phase: "syncing", last: life.last, alarm: waiter },
    effects: [
      {
        type: "start-sync",
        request: life.request,
        before: life.last?.copy ?? null,
      },
    ],
  };
}

function onSynced<W>(life: Lifecycle<W>, outcome: Outcome): Step<W> {
  switch (life.phase) {
    case "syncing":
      return {
        life: { phase: "idle", last: outcome },
        effects: [save(outcome, false), CLOSE_SOURCE, answer(life.alarm)],
      };
    case "stopping":
      return { life: { ...life, phase: "erasing" }, effects: [DELETE_ALL] };
    default:
      return { life, effects: [] };
  }
}

function onErased<W>(life: Lifecycle<W>): Step<W> {
  if (life.phase !== "erasing") return { life, effects: [] };
  if (life.next === null)
    return {
      life: { phase: "idle", last: null },
      effects: [answer(...life.waiters)],
    };
  return {
    life: { phase: "waiting", last: null, request: life.next },
    effects: [save(null, true), SET_ALARM, answer(...life.waiters)],
  };
}

/** The answer of `status()` for a lifecycle, with no progress. */
export function statusOf<W>(life: Lifecycle<W>): ReplicaStatus {
  switch (life.phase) {
    case "idle":
      return life.last ?? { state: "never-synced" };
    case "waiting":
    case "syncing":
      return {
        state: "syncing",
        progress: null,
        copy: life.last?.copy ?? null,
      };
    case "stopping":
    case "erasing":
      return { state: "never-synced" };
  }
}
