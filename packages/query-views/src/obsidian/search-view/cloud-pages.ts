import type { Stream as EffectStream } from "effect";
import { Duration, Effect, Exit, Stream, SubscriptionRef } from "effect";

import type { CloudPages } from "@zotlit/item-query";
import type {
  CloudPdfTextCalls,
  CloudTextProblem,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { CloudTextRefused } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";

/** What a search on a phone finds in the PDFs, whose text only ZotLit Cloud has. */
export type CloudPagesState =
  | { readonly _tag: "CloudReady" | "CloudSearching" }
  | {
      readonly _tag: "CloudPreparing";
      readonly done: number;
      readonly total: number;
    }
  | {
      readonly _tag:
        | "CloudOff"
        | "CloudNoPlan"
        | "CloudOffline"
        | "CloudFailed";
    };

/** Null: ZotLit Cloud gave no answer, and the state says why. */
export type SearchCloudPages = (
  words: string,
) => Effect.Effect<CloudPages | null>;

export interface CloudPageStatus {
  /** Null: nothing is known yet, or nobody is signed in. */
  readonly state: CloudPagesState | null;
  /** Goes up when a search that had no answer from ZotLit Cloud can get one now. */
  readonly checks: number;
}

export interface CloudPageSearch {
  readonly changes: EffectStream.Stream<CloudPageStatus>;
  readonly search: SearchCloudPages;
}

/** The person can still type. */
const REST = Duration.millis(300);
const OFF_IS_KNOWN_FOR = Duration.minutes(1);
const LONGEST_SEARCH = Duration.seconds(15);

const READY: CloudPagesState = { _tag: "CloudReady" };

const STATES: Partial<Record<CloudTextProblem, CloudPagesState | null>> = {
  "sync-ended": { _tag: "CloudOff" },
  "no-zotero": { _tag: "CloudOff" },
  "no-plan": { _tag: "CloudNoPlan" },
  offline: { _tag: "CloudOffline" },
  "signed-out": null,
};

const stateOf = (problem: CloudTextProblem): CloudPagesState | null => {
  const known = STATES[problem];
  return known === undefined ? { _tag: "CloudFailed" } : known;
};

const whileSearching = (
  state: CloudPagesState | null,
): CloudPagesState | null =>
  state?._tag === "CloudOffline" ||
  state?._tag === "CloudFailed" ||
  state?._tag === "CloudPreparing"
    ? state
    : { _tag: "CloudSearching" };

export const makeCloudPageSearch = Effect.fnUntraced(function* (
  calls: Pick<
    CloudPdfTextCalls,
    "signedIn" | "signedInChanges" | "runningSyncId" | "searchPages"
  >,
  online: EffectStream.Stream<unknown>,
): Effect.fn.Return<CloudPageSearch> {
  const status = yield* SubscriptionRef.make<CloudPageStatus>({
    state: null,
    checks: 0,
  });
  const [syncId, forgetSync] = yield* Effect.cachedInvalidateWithTTL(
    Effect.uninterruptible(calls.runningSyncId),
    (exit) => {
      if (Exit.isFailure(exit)) return Duration.zero;
      return exit.value === null ? OFF_IS_KNOWN_FOR : Duration.infinity;
    },
  );
  const update = (
    next: (now: CloudPagesState | null) => CloudPagesState | null,
  ) =>
    SubscriptionRef.update(status, (now) => ({
      ...now,
      state: next(now.state),
    }));
  const set = (next: CloudPagesState | null) => update(() => next);
  const refused = ({ problem }: CloudTextRefused) =>
    Effect.gen(function* () {
      if (problem === "sync-ended") yield* forgetSync;
      yield* set(stateOf(problem));
      return null;
    });
  // The words of a search leave the phone only when the sync is on.
  const isOn = Effect.gen(function* () {
    if (!(yield* calls.signedIn)) {
      yield* set(null);
      return false;
    }
    if ((yield* syncId) !== null) return true;
    yield* set({ _tag: "CloudOff" });
    return false;
  });
  const check = Effect.gen(function* () {
    if (yield* isOn) yield* set(READY);
  }).pipe(
    Effect.catch((error) => refused(error)),
    Effect.andThen(
      SubscriptionRef.update(status, ({ state, checks }) => ({
        state,
        checks: checks + 1,
      })),
    ),
  );
  return {
    changes: Stream.merge(
      SubscriptionRef.changes(status),
      Stream.merge(
        calls.signedInChanges.pipe(Stream.tap(() => forgetSync)),
        online,
      ).pipe(
        Stream.mapEffect(() => check),
        Stream.drain,
      ),
    ),
    search: Effect.fn("CloudPageSearch.search")(
      function* (words) {
        if (!(yield* isOn)) return null;
        yield* Effect.sleep(REST);
        yield* update(whileSearching);
        const found = yield* calls.searchPages(words).pipe(
          Effect.timeoutOrElse({
            duration: LONGEST_SEARCH,
            orElse: () =>
              Effect.fail(CloudTextRefused.make({ problem: "offline" })),
          }),
        );
        yield* set(
          found.state._tag === "Building"
            ? {
                _tag: "CloudPreparing",
                done: found.state.done,
                total: found.state.total,
              }
            : READY,
        );
        return found;
      },
      Effect.catch((error) => refused(error)),
      Effect.onInterrupt(() =>
        update((now) => (now?._tag === "CloudSearching" ? READY : now)),
      ),
    ),
  };
});
