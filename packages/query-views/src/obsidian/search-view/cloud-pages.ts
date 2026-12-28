import type { Stream as EffectStream } from "effect";
import { Clock, Duration, Effect, Exit, Stream, SubscriptionRef } from "effect";

import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import type {
  CloudPdfTextCalls,
  CloudTextProblem,
} from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { CloudTextRefused } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { makeWake } from "@zotlit/shared/wait";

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
        | "CloudNoZotero"
        | "CloudNoPlan"
        | "CloudOffline"
        | "CloudFailed";
    };

export type SearchCloudPages = (
  words: string,
) => Effect.Effect<CloudPages | null>;

export interface CloudPageStatus {
  readonly state: CloudPagesState | null;
  readonly revision: number;
}

export interface CloudPageSearch {
  readonly changes: EffectStream.Stream<CloudPageStatus>;
  readonly search: SearchCloudPages;
  readonly lastPagesFor: (words: string) => CloudPages | null;
}

const TYPING_PAUSE = Duration.millis(300);
const SYNC_IS_KNOWN_FOR = Duration.minutes(1);
const PAGES_ARE_FRESH_FOR = Duration.minutes(1);
const LONGEST_SEARCH = Duration.seconds(15);
// Android gives the page no event for a new connection while a VPN stays up.
const OFFLINE_RETRY = Duration.seconds(10);
const SETUP_RETRY = Duration.minutes(1);

const READY: CloudPagesState = { _tag: "CloudReady" };

const STATES: Partial<Record<CloudTextProblem, CloudPagesState | null>> = {
  "sync-ended": { _tag: "CloudOff" },
  "no-zotero": { _tag: "CloudNoZotero" },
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
  state?._tag === "CloudOffline" || state?._tag === "CloudPreparing"
    ? state
    : { _tag: "CloudSearching" };

const afterEach = (wait: Effect.Effect<void>, retry: Effect.Effect<void>) =>
  Stream.fromEffectDrain(Effect.forever(Effect.andThen(wait, retry)));

export const makeCloudPageSearch = Effect.fnUntraced(function* (
  calls: Pick<
    CloudPdfTextCalls,
    | "signedIn"
    | "signedInChanges"
    | "runningSyncId"
    | "zoteroConnected"
    | "searchPages"
  >,
  userReturns: EffectStream.Stream<unknown>,
): Effect.fn.Return<CloudPageSearch> {
  const status = yield* SubscriptionRef.make<CloudPageStatus>({
    state: null,
    revision: 0,
  });
  let last: {
    readonly words: string;
    readonly pages: CloudPages;
    readonly freshUntil: number;
  } | null = null;
  const lastPagesFor = (words: string) =>
    last?.words === words ? last.pages : null;
  const [syncId, forgetSync] = yield* Effect.cachedInvalidateWithTTL(
    Effect.uninterruptible(calls.runningSyncId),
    (exit) => (Exit.isFailure(exit) ? Duration.zero : SYNC_IS_KNOWN_FOR),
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
      last = null;
      if (problem === "sync-ended") yield* forgetSync;
      yield* set(stateOf(problem));
      return null;
    });
  const isOn = Effect.gen(function* () {
    if (!(yield* calls.signedIn)) {
      yield* set(null);
      return false;
    }
    if ((yield* syncId) !== null) return true;
    yield* set({ _tag: "CloudOff" });
    return false;
  });
  const askAgain = SubscriptionRef.update(status, ({ state, revision }) => ({
    state,
    revision: revision + 1,
  }));
  const check = Effect.gen(function* () {
    if (yield* isOn) yield* set(READY);
  }).pipe(
    Effect.catch((error) => refused(error)),
    Effect.andThen(askAgain),
  );
  const checkWhileOff = Effect.gen(function* () {
    yield* forgetSync;
    if (yield* isOn)
      yield* SubscriptionRef.update(status, ({ revision }) => ({
        state: READY,
        revision: revision + 1,
      }));
  }).pipe(Effect.ignore);
  const checkWhileNoZotero = Effect.gen(function* () {
    if (yield* calls.zoteroConnected) yield* checkWhileOff;
  }).pipe(Effect.ignore);
  const setupWait = makeWake(userReturns)(Effect.sleep(SETUP_RETRY));
  const retries = SubscriptionRef.changes(status).pipe(
    Stream.map(({ state }) => state?._tag),
    Stream.changes,
    Stream.switchMap((tag) => {
      switch (tag) {
        case "CloudOffline":
          return afterEach(Effect.sleep(OFFLINE_RETRY), askAgain);
        case "CloudOff":
          return afterEach(setupWait, checkWhileOff);
        case "CloudNoZotero":
          return afterEach(setupWait, checkWhileNoZotero);
        default:
          return Stream.empty;
      }
    }),
  );
  return {
    changes: Stream.merge(
      SubscriptionRef.changes(status),
      Stream.merge(
        calls.signedInChanges.pipe(
          Stream.tap(() => {
            last = null;
            return forgetSync;
          }),
          Stream.mapEffect(() => check),
        ),
        retries,
      ).pipe(Stream.drain),
    ),
    search: Effect.fn("CloudPageSearch.search")(
      function* (words) {
        const { state } = yield* SubscriptionRef.get(status);
        if (state?._tag === "CloudNoZotero") return null;
        if (!(yield* isOn)) return null;
        const now = yield* Clock.currentTimeMillis;
        if (last !== null && last.words === words && now < last.freshUntil)
          return last.pages;
        yield* Effect.sleep(TYPING_PAUSE);
        yield* update(whileSearching);
        const found = yield* calls.searchPages(words).pipe(
          Effect.timeoutOrElse({
            duration: LONGEST_SEARCH,
            orElse: () =>
              Effect.fail(CloudTextRefused.make({ problem: "offline" })),
          }),
        );
        last =
          found.state._tag === "Building"
            ? null
            : {
                words,
                pages: found,
                freshUntil:
                  (yield* Clock.currentTimeMillis) +
                  Duration.toMillis(PAGES_ARE_FRESH_FOR),
              };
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
    lastPagesFor,
  };
});
