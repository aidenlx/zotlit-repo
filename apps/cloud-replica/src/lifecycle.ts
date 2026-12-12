import type { Copy, ReplicaStatus, SyncRequest } from "./interface.ts";

export type Outcome = Extract<
  ReplicaStatus,
  { readonly state: "ready" | "refused" | "failed" }
>;

export interface Saved {
  readonly outcome: Outcome | null;
  readonly started: boolean;
}

export type Lifecycle<Waiter> =
  | { readonly phase: "idle"; readonly lastOutcome: Outcome | null }
  | {
      readonly phase: "waiting";
      readonly lastOutcome: Outcome | null;
      readonly request: SyncRequest;
    }
  | {
      readonly phase: "syncing";
      readonly lastOutcome: Outcome | null;
      readonly alarmWaiter: Waiter;
    }
  | {
      readonly phase: "stopping";
      readonly syncAfterErase: SyncRequest | null;
      readonly waiters: readonly Waiter[];
    }
  | {
      readonly phase: "erasing";
      readonly syncAfterErase: SyncRequest | null;
      readonly waiters: readonly Waiter[];
    };

export type LifecycleEvent<Waiter> =
  | {
      readonly type: "sync";
      readonly request: SyncRequest;
      readonly waiter: Waiter;
    }
  | { readonly type: "erase"; readonly waiter: Waiter }
  | { readonly type: "alarm"; readonly waiter: Waiter }
  | { readonly type: "synced"; readonly outcome: Outcome }
  | { readonly type: "erased" }
  /** The check of a start found no copy that a reader can open in the store. */
  | { readonly type: "copy-lost" };

export type LifecycleEffect<Waiter> =
  | { readonly type: "save"; readonly saved: Saved }
  | { readonly type: "set-alarm" }
  | {
      readonly type: "start-sync";
      readonly request: SyncRequest;
      readonly before: Copy | null;
    }
  | { readonly type: "close-source" }
  | { readonly type: "stop-sync" }
  | { readonly type: "delete-all" }
  /** Open the store and give `copy-lost` when it holds no copy that a reader can open. */
  | { readonly type: "check-copy" }
  | { readonly type: "answer"; readonly waiters: readonly Waiter[] };

export interface Step<Waiter> {
  readonly life: Lifecycle<Waiter>;
  readonly effects: readonly LifecycleEffect<Waiter>[];
}

export const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";

const save = <Waiter>(
  outcome: Outcome | null,
  started: boolean,
): LifecycleEffect<Waiter> => ({
  type: "save",
  saved: { outcome, started },
});
const answer = <Waiter>(
  ...waiters: readonly Waiter[]
): LifecycleEffect<Waiter> => ({
  type: "answer",
  waiters,
});
const SET_ALARM = { type: "set-alarm" } as const;
const CLOSE_SOURCE = { type: "close-source" } as const;
const STOP_SYNC = { type: "stop-sync" } as const;
const DELETE_ALL = { type: "delete-all" } as const;
const CHECK_COPY = { type: "check-copy" } as const;

/**
 * The object starts from what it saved. The end of a sync saves the copy that the store holds, so only a sync that stopped with the object leaves a copy to check: it can have emptied the store before it stopped.
 */
export function start<Waiter>({ outcome, started }: Saved): Step<Waiter> {
  if (!started)
    return { life: { phase: "idle", lastOutcome: outcome }, effects: [] };
  const lastOutcome: Outcome = {
    state: "failed",
    reason: STOPPED,
    copy: outcome?.copy ?? null,
  };
  return {
    life: { phase: "idle", lastOutcome },
    effects: [
      save(lastOutcome, false),
      ...(lastOutcome.copy === null ? [] : [CHECK_COPY]),
    ],
  };
}

export function step<Waiter>(
  life: Lifecycle<Waiter>,
  event: LifecycleEvent<Waiter>,
): Step<Waiter> {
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
    case "copy-lost":
      return onCopyLost(life);
  }
}

function onSync<Waiter>(
  life: Lifecycle<Waiter>,
  request: SyncRequest,
  waiter: Waiter,
): Step<Waiter> {
  switch (life.phase) {
    case "idle":
      return {
        life: { phase: "waiting", lastOutcome: life.lastOutcome, request },
        effects: [save(life.lastOutcome, true), SET_ALARM, answer(waiter)],
      };
    case "waiting":
    case "syncing":
      return { life, effects: [answer(waiter)] };
    case "stopping":
    case "erasing":
      return {
        life: {
          ...life,
          syncAfterErase: life.syncAfterErase ?? request,
          waiters: [...life.waiters, waiter],
        },
        effects: [],
      };
  }
}

function onErase<Waiter>(
  life: Lifecycle<Waiter>,
  waiter: Waiter,
): Step<Waiter> {
  switch (life.phase) {
    case "idle":
    case "waiting":
      return {
        life: { phase: "erasing", syncAfterErase: null, waiters: [waiter] },
        effects: [CLOSE_SOURCE, DELETE_ALL],
      };
    case "syncing":
      return {
        life: {
          phase: "stopping",
          syncAfterErase: null,
          waiters: [life.alarmWaiter, waiter],
        },
        effects: [STOP_SYNC],
      };
    case "stopping":
    case "erasing":
      return {
        life: {
          ...life,
          syncAfterErase: null,
          waiters: [...life.waiters, waiter],
        },
        effects: [],
      };
  }
}

function onAlarm<Waiter>(
  life: Lifecycle<Waiter>,
  waiter: Waiter,
): Step<Waiter> {
  if (life.phase !== "waiting") return { life, effects: [answer(waiter)] };
  return {
    life: {
      phase: "syncing",
      lastOutcome: life.lastOutcome,
      alarmWaiter: waiter,
    },
    effects: [
      {
        type: "start-sync",
        request: life.request,
        before: life.lastOutcome?.copy ?? null,
      },
    ],
  };
}

function onSynced<Waiter>(
  life: Lifecycle<Waiter>,
  outcome: Outcome,
): Step<Waiter> {
  switch (life.phase) {
    case "syncing":
      return {
        life: { phase: "idle", lastOutcome: outcome },
        effects: [save(outcome, false), CLOSE_SOURCE, answer(life.alarmWaiter)],
      };
    case "stopping":
      return { life: { ...life, phase: "erasing" }, effects: [DELETE_ALL] };
    default:
      return { life, effects: [] };
  }
}

function onErased<Waiter>(life: Lifecycle<Waiter>): Step<Waiter> {
  if (life.phase !== "erasing") return { life, effects: [] };
  if (life.syncAfterErase === null)
    return {
      life: { phase: "idle", lastOutcome: null },
      effects: [answer(...life.waiters)],
    };
  return {
    life: { phase: "waiting", lastOutcome: null, request: life.syncAfterErase },
    effects: [save(null, true), SET_ALARM, answer(...life.waiters)],
  };
}

function onCopyLost<Waiter>(life: Lifecycle<Waiter>): Step<Waiter> {
  if (
    life.phase === "stopping" ||
    life.phase === "erasing" ||
    life.lastOutcome === null ||
    life.lastOutcome.state === "ready"
  )
    return { life, effects: [] };
  const lastOutcome: Outcome = { ...life.lastOutcome, copy: null };
  return {
    life: { ...life, lastOutcome },
    effects: [save(lastOutcome, life.phase !== "idle")],
  };
}

export function statusOf<Waiter>(life: Lifecycle<Waiter>): ReplicaStatus {
  switch (life.phase) {
    case "idle":
      return life.lastOutcome ?? { state: "never-synced" };
    case "waiting":
    case "syncing":
      return {
        state: "syncing",
        progress: null,
        copy: life.lastOutcome?.copy ?? null,
      };
    case "stopping":
    case "erasing":
      return { state: "never-synced" };
  }
}
