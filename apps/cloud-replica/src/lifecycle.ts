import type { Copy, ReplicaStatus, SyncRequest } from "./interface.ts";

/** The end of a sync, as `status()` gives it and `replica_state` stores it. */
export type Outcome = Extract<
  ReplicaStatus,
  { readonly state: "ready" | "refused" | "failed" }
>;

/** The row of `replica_state`: the outcome of the last sync that ended, and whether a sync was asked for since. */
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
  /** An erase stopped the sync that ran, and waits for its end. */
  | {
      readonly phase: "stopping";
      readonly next: SyncRequest | null;
      readonly waiters: readonly W[];
    }
  /** An erase removes each row. `next` is a sync that a call asked for after the erase: it starts when the erase ends. */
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
