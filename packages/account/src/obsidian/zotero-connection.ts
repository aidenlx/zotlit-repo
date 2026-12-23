import type { AccountApiError } from "#core/api.ts";
import type { AccountState } from "#core/state.ts";
import type { Redacted } from "effect";
import {
  Clock,
  Duration,
  Effect,
  Equal,
  Layer,
  Option,
  PubSub,
  Ref,
  Semaphore,
  Stream,
} from "effect";

import type { ZoteroConnection } from "@zotlit/cloud-contract";
import type {
  AccountZoteroState,
  ZoteroUnavailable,
} from "@zotlit/obsidian-kit/account-zotero.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import { Account } from "#core/account.ts";
import { failedRead } from "#core/read-failure.ts";

const unavailable = (reason: ZoteroUnavailable): AccountZoteroState => ({
  kind: "unavailable",
  reason,
});

const failed = unavailable({ kind: "cloud", retryAt: undefined });

const SIGNED_OUT: AccountZoteroState = { kind: "signed-out" };

export function zoteroStateOf(error: AccountApiError): AccountZoteroState {
  switch (error._tag) {
    case "AccountSignedOut":
      return SIGNED_OUT;
    case "AccountRefreshUnsettled":
      return error.reason === "transport"
        ? unavailable({ kind: "offline" })
        : failed;
    case "AccountRefused":
      return unavailable({
        kind: error.refusal.code === "zotero_unavailable" ? "zotero" : "cloud",
        retryAt: error.refusal.retryAt,
      });
    case "Unauthorized":
      return failed;
    case "AccountApiFailed":
      if (error.category === "transport")
        return unavailable({ kind: "offline" });
      switch (error.code) {
        case "zotero_not_connected":
          return { kind: "not-connected" };
        case "zotero_key_refused":
          return { kind: "refused" };
        case "client_update_required":
          return unavailable({ kind: "update-required" });
        case "insufficient_scope":
          return unavailable({ kind: "not-allowed" });
        default:
          return failed;
      }
  }
}

const connectedOf = ({
  status,
  user_id,
  user_name,
  access,
  key,
}: ZoteroConnection): AccountZoteroState =>
  status === "active"
    ? { kind: "connected", userId: user_id, userName: user_name, access, key }
    : failed;

/** The hold of a failed read, so that reads at the same time send one request. */
export const FAILED_READ_HOLD = Duration.seconds(10);

const heldUntil = (
  state: AccountZoteroState,
  now: number,
): number | undefined => {
  switch (state.kind) {
    case "connected":
    case "not-connected":
    case "refused":
      return Number.POSITIVE_INFINITY;
    case "signed-out":
      return undefined;
    case "unavailable":
      break;
  }
  const { reason } = state;
  if (reason.kind === "update-required" || reason.kind === "not-allowed")
    return Number.POSITIVE_INFINITY;
  const retryAt = reason.kind === "offline" ? undefined : reason.retryAt;
  return retryAt ?? now + Duration.toMillis(FAILED_READ_HOLD);
};

const isSignedIn = (state: AccountState) => state._tag === "SignedIn";

interface Memory {
  readonly generation: number;
  readonly held: Option.Option<{
    readonly state: AccountZoteroState;
    readonly until: number;
    /** The answer came after Zotero refused the key that was held before. */
    readonly renewed: boolean;
  }>;
}

export const makeAccountZotero = Effect.fnUntraced(function* (
  account: Account["Service"],
) {
  const lock = yield* Semaphore.make(1);
  const memory = yield* Ref.make<Memory>({
    generation: 0,
    held: Option.none(),
  });
  const start = yield* account.state;
  const signedIn = yield* Ref.make(isSignedIn(start));
  const flips = yield* Effect.acquireRelease(
    PubSub.unbounded<void>(),
    (pubsub) => PubSub.shutdown(pubsub),
  );

  const forget = Ref.update(memory, ({ generation }) => ({
    generation: generation + 1,
    held: Option.none(),
  }));

  yield* Effect.forkScoped(
    Stream.runForEach(account.changes, (state) =>
      Effect.flatMap(Ref.getAndSet(signedIn, isSignedIn(state)), (before) =>
        before === isSignedIn(state)
          ? Effect.void
          : Effect.andThen(forget, PubSub.publish(flips, undefined)),
      ),
    ),
  );

  const settled = (
    operation: string,
    error: AccountApiError,
  ): Effect.Effect<AccountZoteroState> => {
    const state = zoteroStateOf(error);
    if (state.kind !== "unavailable") return Effect.succeed(state);
    const { category, status, code, requestId } = failedRead(error);
    return Effect.logWarning("Could not read the Zotero connection").pipe(
      Effect.annotateLogs({
        operation,
        category,
        ...(status === undefined ? {} : { status }),
        ...(code === undefined ? {} : { code }),
        ...(requestId === undefined ? {} : { requestId }),
      }),
      Effect.as(state),
    );
  };

  const keep = (
    generation: number,
    state: AccountZoteroState,
    renewed: boolean,
  ) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      const until = heldUntil(state, now);
      return until === undefined
        ? Effect.void
        : Ref.update(memory, (before) =>
            before.generation === generation
              ? { generation, held: Option.some({ state, until, renewed }) }
              : before,
          );
    });

  const read = Effect.fnUntraced(function* (renewed: boolean) {
    const { generation } = yield* Ref.get(memory);
    const state = yield* account.api.zotero.connection.pipe(
      Effect.map((connection) => connectedOf(connection)),
      Effect.catch((error) => settled("read-zotero-connection", error)),
    );
    yield* keep(generation, state, renewed);
    return state;
  });

  const heldNow = Effect.zipWith(
    Ref.get(memory),
    Clock.currentTimeMillis,
    ({ held }, now) => Option.filter(held, ({ until }) => now < until),
  );

  const current = Effect.flatMap(account.state, (state) =>
    isSignedIn(state)
      ? Effect.flatMap(heldNow, (held) =>
          Option.match(held, {
            onNone: () => read(false),
            onSome: ({ state }) => Effect.succeed(state),
          }),
        )
      : Effect.as(forget, SIGNED_OUT),
  );

  const check = Effect.gen(function* () {
    const { generation } = yield* Ref.get(memory);
    const state = yield* account.api.zotero.checkKey.pipe(
      Effect.flatMap(({ status }) => {
        if (status === "active") return read(true);
        return Effect.succeed<AccountZoteroState>(
          status === "refused" ? { kind: "refused" } : failed,
        );
      }),
      Effect.catch((error) => settled("check-zotero-key", error)),
    );
    if (state.kind === "refused" || state.kind === "not-connected")
      yield* keep(generation, state, true);
    return state;
  });

  const afterRefusal = (
    key: Redacted.Redacted<string>,
    again: Effect.Effect<AccountZoteroState>,
  ) =>
    Effect.flatMap(heldNow, (held) =>
      Option.match(held, {
        onNone: () => current,
        onSome: ({ state, renewed }) => {
          if (state.kind !== "connected" || !Equal.equals(state.key, key))
            return Effect.succeed(state);
          return renewed ? again : read(true);
        },
      }),
    );

  const serial = <A>(name: string, body: Effect.Effect<A>) =>
    Semaphore.withPermit(lock)(body).pipe(
      Effect.withSpan(`AccountZotero.${name}`),
      withLogCategory("account"),
    );

  return {
    signedIn: Effect.map(account.state, (state) => isSignedIn(state)),
    changes: Stream.fromPubSub(flips),
    current: serial("current", current),
    refresh: serial("refresh", Effect.andThen(forget, current)),
    openAccountPage: account.openCloudPage("account"),
    openAccessPage: account.openCloudPage("zotero-access"),
    pageClosed: account.pageClosed,
    renew: (key: Redacted.Redacted<string>) =>
      serial("renew", afterRefusal(key, current)),
    reportRefused: (key: Redacted.Redacted<string>) =>
      serial("reportRefused", afterRefusal(key, check)),
  };
});

export const layerAccountZotero: Layer.Layer<AccountZotero, never, Account> =
  Layer.effect(
    AccountZotero,
    Effect.map(
      Effect.flatMap(Account, (account) => makeAccountZotero(account)),
      (zotero) => AccountZotero.of(Option.some(zotero)),
    ),
  );

export const layerNoAccountZotero: Layer.Layer<AccountZotero> = Layer.succeed(
  AccountZotero,
  AccountZotero.of(Option.none()),
);
