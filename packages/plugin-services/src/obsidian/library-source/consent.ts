import { Effect } from "effect";

import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { unavailable } from "./reads-facade.ts";
import type { ReplicaFolderRefused } from "./stored-replica.ts";

export const CONSENTED_ACCOUNT_KEY = "zotlit-online-library-account";
export const PENDING_REMOVAL_KEY = "zotlit-online-library-removal";
/** `true` from "Remove the online library data" until the researcher turns the online library on again. */
export const TURNED_OFF_KEY = "zotlit-online-library-off";
/** `true` while the present sign-in is known to have the Zotero user of the stored library. */
export const SIGN_IN_MATCHES_KEY = "zotlit-online-library-sign-in-matches";
const REPLICA_LEFT = "replica" as const;

export interface RemovalSteps {
  readonly forgetKey: Effect.Effect<void, DbUnavailable>;
  readonly deleteReplica: Effect.Effect<
    void,
    DbUnavailable | ReplicaFolderRefused
  >;
}

export interface Consent {
  readonly current: Effect.Effect<number | null, DbUnavailable>;
  readonly removalPending: Effect.Effect<boolean, DbUnavailable>;
  readonly turnedOff: Effect.Effect<boolean, DbUnavailable>;
  readonly turnOn: Effect.Effect<void, DbUnavailable>;
  readonly signInMatches: Effect.Effect<boolean, DbUnavailable>;
  setSignInMatches(matches: boolean): Effect.Effect<void, DbUnavailable>;
  grantFirst(
    userID: number,
    fromAccount: boolean,
  ): Effect.Effect<void, DbUnavailable>;
  replaceWith(
    userID: number,
    fromAccount: boolean,
  ): Effect.Effect<void, DbUnavailable>;
  remove(steps: RemovalSteps): Effect.Effect<void, DbUnavailable>;
  finishRemoval(steps: RemovalSteps): Effect.Effect<void, DbUnavailable>;
}

export function makeConsent(storage: DeviceStorage["Service"]): Consent {
  const read = (key: string) =>
    storage.load(key).pipe(
      Effect.tapError((error) =>
        Effect.logWarning(
          "A device record of the online library is unreadable",
        ).pipe(Effect.annotateLogs({ key, error: error.message })),
      ),
      Effect.mapError(() => unavailable(m.settings_online_record_unreadable())),
    );
  const write = (key: string, value: unknown) =>
    storage
      .save(key, value)
      .pipe(
        Effect.mapError(() => unavailable(m.settings_online_record_unsaved())),
      );
  const current = Effect.map(read(CONSENTED_ACCOUNT_KEY), (raw) =>
    typeof raw === "number" && Number.isInteger(raw) ? raw : null,
  );
  const removalStage = Effect.map(read(PENDING_REMOVAL_KEY), (raw) =>
    raw === true || raw === REPLICA_LEFT ? raw : null,
  );
  const removalPending = Effect.map(removalStage, (stage) => stage !== null);
  const removeFrom = (stage: true | typeof REPLICA_LEFT, steps: RemovalSteps) =>
    Effect.gen(function* () {
      if (stage === true) {
        yield* write(TURNED_OFF_KEY, true);
        yield* steps.forgetKey;
        yield* write(CONSENTED_ACCOUNT_KEY, null);
        yield* write(PENDING_REMOVAL_KEY, REPLICA_LEFT);
      }
      yield* steps.deleteReplica;
      yield* write(PENDING_REMOVAL_KEY, null);
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "ReplicaFolderRefused"
          ? error
          : unavailable(m.settings_online_remove_key_unsaved()),
      ),
      Effect.catchTag("ReplicaFolderRefused", (refused) =>
        Effect.andThen(
          write(PENDING_REMOVAL_KEY, null),
          Effect.fail(unavailable(refused.message)),
        ),
      ),
      Effect.andThen(Effect.logInfo("The online library data was removed")),
    );
  const isSet = (key: string) => Effect.map(read(key), (raw) => raw === true);
  const setSignInMatches = (matches: boolean) =>
    Effect.flatMap(isSet(SIGN_IN_MATCHES_KEY), (before) =>
      before === matches
        ? Effect.void
        : write(SIGN_IN_MATCHES_KEY, matches ? true : null),
    );
  return {
    current,
    removalPending,
    turnedOff: isSet(TURNED_OFF_KEY),
    turnOn: write(TURNED_OFF_KEY, null),
    signInMatches: isSet(SIGN_IN_MATCHES_KEY),
    setSignInMatches,
    grantFirst: Effect.fn("Consent.grantFirst")(function* (
      userID: number,
      fromAccount: boolean,
    ) {
      if (yield* removalPending) return;
      if ((yield* current) !== null) return;
      yield* setSignInMatches(fromAccount);
      yield* write(CONSENTED_ACCOUNT_KEY, userID);
      yield* Effect.logInfo(
        "The online library downloads the libraries of the account of the key",
      );
    }),
    replaceWith: Effect.fn("Consent.replaceWith")(function* (
      userID: number,
      fromAccount: boolean,
    ) {
      yield* setSignInMatches(fromAccount);
      yield* write(CONSENTED_ACCOUNT_KEY, userID);
      yield* Effect.logInfo(
        "The online library replaces the data with the libraries of the new account",
      );
    }),
    remove: Effect.fn("Consent.remove")(function* (steps: RemovalSteps) {
      yield* write(PENDING_REMOVAL_KEY, true).pipe(
        Effect.mapError(() =>
          unavailable(m.settings_online_remove_not_started()),
        ),
      );
      yield* removeFrom(true, steps);
    }),
    finishRemoval: Effect.fn("Consent.finishRemoval")(function* (
      steps: RemovalSteps,
    ) {
      const stage = yield* removalStage;
      if (stage !== null) yield* removeFrom(stage, steps);
    }),
  };
}
