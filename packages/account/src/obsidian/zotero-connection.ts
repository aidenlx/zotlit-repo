import type { AccountApiError } from "#core/api.ts";
import type { AccountState } from "#core/state.ts";
import { Clock, Effect, Layer, Option, Ref, Semaphore, Stream } from "effect";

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

const heldUntil = (state: AccountZoteroState): number | undefined => {
  switch (state.kind) {
    case "connected":
    case "not-connected":
    case "refused":
      return Number.POSITIVE_INFINITY;
    case "unavailable":
      return "retryAt" in state.reason ? state.reason.retryAt : undefined;
    case "signed-out":
      return undefined;
  }
};

const isSignedIn = (state: AccountState) => state._tag === "SignedIn";

interface Memory {
  readonly generation: number;
  readonly held: Option.Option<{
    readonly state: AccountZoteroState;
    readonly until: number;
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

  const forget = Ref.update(memory, ({ generation }) => ({
    generation: generation + 1,
    held: Option.none(),
  }));

  yield* Effect.forkScoped(
    Stream.runForEach(account.changes, (state) =>
      Effect.flatMap(Ref.getAndSet(signedIn, isSignedIn(state)), (before) =>
        before === isSignedIn(state) ? Effect.void : forget,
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

  const keep = (generation: number, state: AccountZoteroState) => {
    const until = heldUntil(state);
    return until === undefined
      ? Effect.void
      : Ref.update(memory, (now) =>
          now.generation === generation
            ? { generation, held: Option.some({ state, until }) }
            : now,
        );
  };

  const read = Effect.gen(function* () {
    const { generation } = yield* Ref.get(memory);
    const state = yield* account.api.zotero.connection.pipe(
      Effect.map((connection) => connectedOf(connection)),
      Effect.catch((error) => settled("read-zotero-connection", error)),
    );
    yield* keep(generation, state);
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
            onNone: () => read,
            onSome: ({ state }) => Effect.succeed(state),
          }),
        )
      : Effect.as(forget, SIGNED_OUT),
  );

  const checked = Effect.gen(function* () {
    const { generation } = yield* Ref.get(memory);
    const state = yield* account.api.zotero.checkKey.pipe(
      Effect.flatMap(({ status }) => {
        if (status === "active") return current;
        return Effect.succeed<AccountZoteroState>(
          status === "refused" ? { kind: "refused" } : failed,
        );
      }),
      Effect.catch((error) => settled("check-zotero-key", error)),
    );
    if (state.kind === "refused" || state.kind === "not-connected")
      yield* keep(generation, state);
    return state;
  });

  const serial = <A>(name: string, body: Effect.Effect<A>) =>
    Semaphore.withPermit(lock)(body).pipe(
      Effect.withSpan(`AccountZotero.${name}`),
      withLogCategory("account"),
    );

  return {
    current: serial("current", current),
    refresh: serial("refresh", read),
    reportRefused: serial("reportRefused", checked),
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
