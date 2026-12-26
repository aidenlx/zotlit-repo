import type { Copy, ReplicaStatus, SyncCommand } from "./interface.ts";

export type Outcome = Extract<
  ReplicaStatus,
  { readonly state: "ready" | "refused" | "failed" | "outdated" }
>;

export interface Saved {
  readonly outcome: Outcome | null;
  readonly started: boolean;
}

export type Wakeup =
  | { readonly type: "start-sync"; readonly request: SyncCommand }
  | { readonly type: "open-slice" }
  | { readonly type: "index-pdf-texts" };

export type Lifecycle<Waiter> =
  | { readonly phase: "idle"; readonly lastOutcome: Outcome | null }
  | {
      readonly phase: "waiting";
      readonly lastOutcome: Outcome | null;
      readonly wakeup: Wakeup;
    }
  | {
      readonly phase: "syncing";
      readonly lastOutcome: Outcome | null;
      readonly alarmWaiter: Waiter;
    }
  | {
      readonly phase: "indexing";
      readonly lastOutcome: Outcome | null;
      readonly alarmWaiter: Waiter;
      /** A text came after the start of this slice, which can have read the list of texts before it. */
      readonly again: boolean;
    }
  | {
      readonly phase: "stopping";
      readonly syncAfterErase: SyncCommand | null;
      readonly waiters: readonly Waiter[];
    }
  | {
      readonly phase: "erasing";
      readonly syncAfterErase: SyncCommand | null;
      readonly waiters: readonly Waiter[];
    };

export type LifecycleEvent<Waiter> =
  | {
      readonly type: "sync";
      readonly request: SyncCommand;
      readonly waiter: Waiter;
    }
  | { readonly type: "erase"; readonly waiter: Waiter }
  | { readonly type: "alarm"; readonly waiter: Waiter }
  | { readonly type: "sliced" }
  | { readonly type: "synced"; readonly outcome: Outcome }
  | { readonly type: "erased" }
  | { readonly type: "copy-lost" }
  | { readonly type: "index-due" }
  | { readonly type: "indexed"; readonly isComplete: boolean };

export type LifecycleEffect<Waiter> =
  | { readonly type: "save"; readonly saved: Saved }
  | { readonly type: "set-alarm" }
  | {
      readonly type: "start-sync";
      readonly request: SyncCommand;
      readonly before: Copy | null;
    }
  | { readonly type: "open-slice" }
  | { readonly type: "close-source" }
  | { readonly type: "stop-sync" }
  | { readonly type: "delete-all" }
  | { readonly type: "check-copy" }
  | { readonly type: "match-pdf-texts" }
  | { readonly type: "index-pdf-texts" }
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
  return `The sync stopped: in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, Zotero answered no request with data and the sync did not move. Call sync again later: it continues from the last write.` as const;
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
const CLOSE_SOURCE = { type: "close-source" } as const;
const STOP_SYNC = { type: "stop-sync" } as const;
const DELETE_ALL = { type: "delete-all" } as const;
const CHECK_COPY = { type: "check-copy" } as const;
const MATCH_PDF_TEXTS = { type: "match-pdf-texts" } as const;
const INDEX_PDF_TEXTS = { type: "index-pdf-texts" } as const;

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
    case "index-due":
      return onIndexDue(life);
    case "indexed":
      return onIndexed(life, event.isComplete);
  }
}

function waitForAlarm<Waiter>(
  lastOutcome: Outcome | null,
  wakeup: Wakeup,
  waiters: readonly Waiter[],
): Step<Waiter> {
  return {
    life: { phase: "waiting", lastOutcome, wakeup },
    effects: [
      ...(wakeup.type === "start-sync"
        ? [save<Waiter>(lastOutcome, true)]
        : []),
      { type: "set-alarm" },
      answer(...waiters),
    ],
  };
}

const isSyncAsked = <Waiter>(life: Lifecycle<Waiter>): boolean =>
  life.phase === "syncing" ||
  (life.phase === "waiting" && life.wakeup.type !== "index-pdf-texts");

const alarmWaiters = <Waiter>(life: Lifecycle<Waiter>): readonly Waiter[] =>
  life.phase === "syncing" || life.phase === "indexing"
    ? [life.alarmWaiter]
    : [];

function onSync<Waiter>(
  life: Lifecycle<Waiter>,
  request: SyncCommand,
  waiter: Waiter,
): Step<Waiter> {
  switch (life.phase) {
    case "idle":
    case "waiting":
    case "syncing":
    case "indexing":
      if (isSyncAsked(life)) return { life, effects: [answer(waiter)] };
      return waitForAlarm(life.lastOutcome, { type: "start-sync", request }, [
        ...alarmWaiters(life),
        waiter,
      ]);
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

function runningSync<Waiter>(life: Lifecycle<Waiter>): boolean {
  return (
    life.phase === "syncing" ||
    (life.phase === "waiting" && life.wakeup.type === "open-slice")
  );
}

function onErase<Waiter>(
  life: Lifecycle<Waiter>,
  waiter: Waiter,
): Step<Waiter> {
  switch (life.phase) {
    case "idle":
    case "waiting":
    case "syncing":
    case "indexing": {
      const next = {
        syncAfterErase: null,
        waiters: [...alarmWaiters(life), waiter],
      };
      return runningSync(life)
        ? { life: { phase: "stopping", ...next }, effects: [STOP_SYNC] }
        : {
            life: { phase: "erasing", ...next },
            effects: [CLOSE_SOURCE, DELETE_ALL],
          };
    }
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

const indexSlice = <Waiter>(
  lastOutcome: Outcome | null,
  alarmWaiter: Waiter,
): Step<Waiter> => ({
  life: { phase: "indexing", lastOutcome, alarmWaiter, again: false },
  effects: [INDEX_PDF_TEXTS],
});

function onAlarm<Waiter>(
  life: Lifecycle<Waiter>,
  waiter: Waiter,
): Step<Waiter> {
  // An object that stopped in an index slice starts idle, and gets the alarm of that slice.
  if (life.phase === "idle" && life.lastOutcome?.copy != null)
    return indexSlice(life.lastOutcome, waiter);
  if (life.phase !== "waiting") return { life, effects: [answer(waiter)] };
  const { wakeup, lastOutcome } = life;
  if (wakeup.type === "index-pdf-texts") return indexSlice(lastOutcome, waiter);
  return {
    life: { phase: "syncing", lastOutcome, alarmWaiter: waiter },
    effects: [
      wakeup.type === "start-sync"
        ? { ...wakeup, before: lastOutcome?.copy ?? null }
        : wakeup,
    ],
  };
}

function onSliced<Waiter>(life: Lifecycle<Waiter>): Step<Waiter> {
  if (life.phase !== "syncing") return { life, effects: [] };
  return waitForAlarm(life.lastOutcome, { type: "open-slice" }, [
    life.alarmWaiter,
  ]);
}

function onSynced<Waiter>(
  life: Lifecycle<Waiter>,
  outcome: Outcome,
): Step<Waiter> {
  if (life.phase === "stopping")
    return { life: { ...life, phase: "erasing" }, effects: [DELETE_ALL] };
  if (!runningSync(life)) return { life, effects: [] };
  return {
    life: { phase: "idle", lastOutcome: outcome },
    effects: [
      save(outcome, false),
      CLOSE_SOURCE,
      ...(outcome.copy === null ? [] : [MATCH_PDF_TEXTS]),
      answer(...alarmWaiters(life)),
    ],
  };
}

function onErased<Waiter>(life: Lifecycle<Waiter>): Step<Waiter> {
  if (life.phase !== "erasing") return { life, effects: [] };
  if (life.syncAfterErase === null)
    return {
      life: { phase: "idle", lastOutcome: null },
      effects: [answer(...life.waiters)],
    };
  return waitForAlarm(
    null,
    { type: "start-sync", request: life.syncAfterErase },
    life.waiters,
  );
}

function onIndexDue<Waiter>(life: Lifecycle<Waiter>): Step<Waiter> {
  if (life.phase === "indexing")
    return { life: { ...life, again: true }, effects: [] };
  if (life.phase !== "idle" || life.lastOutcome?.copy == null)
    return { life, effects: [] };
  return waitForAlarm(life.lastOutcome, INDEX_PDF_TEXTS, []);
}

function onIndexed<Waiter>(
  life: Lifecycle<Waiter>,
  isComplete: boolean,
): Step<Waiter> {
  if (life.phase !== "indexing") return { life, effects: [] };
  const { lastOutcome, alarmWaiter } = life;
  if (!isComplete || life.again)
    return waitForAlarm(lastOutcome, INDEX_PDF_TEXTS, [alarmWaiter]);
  return {
    life: { phase: "idle", lastOutcome },
    effects: [answer(alarmWaiter)],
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
    effects: [save(lastOutcome, isSyncAsked(life))],
  };
}

export function statusOf<Waiter>(life: Lifecycle<Waiter>): ReplicaStatus {
  switch (life.phase) {
    case "idle":
    case "indexing":
      return life.lastOutcome ?? { state: "never-synced" };
    case "waiting":
    case "syncing":
      if (!isSyncAsked(life))
        return life.lastOutcome ?? { state: "never-synced" };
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
