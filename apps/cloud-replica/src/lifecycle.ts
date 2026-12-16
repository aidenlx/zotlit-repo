import type { Copy, ReplicaStatus, SyncRequest } from "./interface.ts";

export type Outcome = Extract<
  ReplicaStatus,
  { readonly state: "ready" | "refused" | "failed" | "outdated" }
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
      readonly alarmWaiter: Waiter | null;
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
  | { readonly type: "sliced" }
  | { readonly type: "synced"; readonly outcome: Outcome }
  | { readonly type: "erased" }
  | { readonly type: "copy-lost" };

export type LifecycleEffect<Waiter> =
  | { readonly type: "save"; readonly saved: Saved }
  | { readonly type: "set-alarm" }
  | { readonly type: "set-alarm-if-lost" }
  | {
      readonly type: "start-sync";
      readonly request: SyncRequest;
      readonly before: Copy | null;
    }
  | { readonly type: "open-slice" }
  | { readonly type: "close-source" }
  | { readonly type: "stop-sync" }
  | { readonly type: "delete-all" }
  | { readonly type: "check-copy" }
  | { readonly type: "answer"; readonly waiters: readonly Waiter[] };

export interface Step<Waiter> {
  readonly life: Lifecycle<Waiter>;
  readonly effects: readonly LifecycleEffect<Waiter>[];
}

export const STOPPED =
  "The sync stopped before it finished. Call sync again: it continues from the last write.";

export const OUTDATED = {
  state: "outdated",
  reason:
    "An update of ZotLit changed the format of the copy of the library. Call sync: it downloads the library again.",
  copy: null,
} as const satisfies Outcome;

export const noProgress = (ms: number) => {
  const minutes = Math.ceil(ms / 60_000);
  return `The sync stopped: in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, Zotero answered no request with data and the sync did not move. Call sync again later: it continues from the last write.`;
};

export const COPY_LOST =
  "The store of the object holds no copy of the library. Call sync: it downloads the library again.";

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
const waitersOf = <Waiter>(waiter: Waiter | null): Waiter[] =>
  waiter === null ? [] : [waiter];
const SET_ALARM = { type: "set-alarm" } as const;
const SET_ALARM_IF_LOST = { type: "set-alarm-if-lost" } as const;
const OPEN_SLICE = { type: "open-slice" } as const;
const CLOSE_SOURCE = { type: "close-source" } as const;
const STOP_SYNC = { type: "stop-sync" } as const;
const DELETE_ALL = { type: "delete-all" } as const;
const CHECK_COPY = { type: "check-copy" } as const;

export function start<Waiter>(
  { outcome, started }: Saved,
  stamp: number,
): Step<Waiter> {
  const outdated = outcome?.copy != null && outcome.copy.stamp !== stamp;
  if (!started)
    return {
      life: { phase: "idle", lastOutcome: outdated ? OUTDATED : outcome },
      effects: [],
    };
  const lastOutcome: Outcome = outdated
    ? OUTDATED
    : { state: "failed", reason: STOPPED, copy: outcome?.copy ?? null };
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
    case "sliced":
      return onSliced(life);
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
      return { life, effects: [SET_ALARM_IF_LOST, answer(waiter)] };
    case "syncing":
      return {
        life,
        effects:
          life.alarmWaiter === null
            ? [SET_ALARM_IF_LOST, answer(waiter)]
            : [answer(waiter)],
      };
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
          waiters: [...waitersOf(life.alarmWaiter), waiter],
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
  if (life.phase === "syncing" && life.alarmWaiter === null)
    return { life: { ...life, alarmWaiter: waiter }, effects: [OPEN_SLICE] };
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

function onSliced<Waiter>(life: Lifecycle<Waiter>): Step<Waiter> {
  if (life.phase !== "syncing" || life.alarmWaiter === null)
    return { life, effects: [] };
  return {
    life: { ...life, alarmWaiter: null },
    effects: [SET_ALARM, answer(life.alarmWaiter)],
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
        effects: [
          save(outcome, false),
          CLOSE_SOURCE,
          answer(...waitersOf(life.alarmWaiter)),
        ],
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
    life.lastOutcome?.copy == null
  )
    return { life, effects: [] };
  const lastOutcome: Outcome =
    life.lastOutcome.state === "ready"
      ? { state: "failed", reason: COPY_LOST, copy: null }
      : { ...life.lastOutcome, copy: null };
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
