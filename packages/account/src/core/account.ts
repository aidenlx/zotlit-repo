import type { Stream } from "effect";
import type { Redacted } from "effect";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Result,
  Semaphore,
  SubscriptionRef,
} from "effect";
import { HttpClient } from "effect/http";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import type { AccountApi, AccountApiError } from "./api.ts";
import { makeAccountApi } from "./api.ts";
import type { CloudConfig } from "./cloud.ts";
import type { TokenRequestFailed, Tokens } from "./oauth.ts";
import {
  authorizeUrl,
  exchangeCode,
  newSignIn,
  refreshTokens,
} from "./oauth.ts";
import { Browser, PendingStore, TokenStore } from "./ports.ts";
import type {
  CallbackFailure,
  CallbackParams,
  ReadFailure,
  TokenFailure,
} from "./state.ts";
import {
  AccountEvent,
  AccountRefreshUnsettled,
  AccountSignedOut,
  AccountState,
  CallbackOutcome,
  transition,
} from "./state.ts";

const SIGN_IN_LIFETIME_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_MARGIN_MS = 30 * 1000;
const REFRESH_TOKEN_REJECTED = "invalid_grant";

export class Account extends Context.Service<
  Account,
  {
    readonly state: Effect.Effect<AccountState>;
    readonly changes: Stream.Stream<AccountState>;
    readonly signIn: Effect.Effect<void>;
    readonly cancelSignIn: Effect.Effect<void>;
    receiveCallback(params: CallbackParams): Effect.Effect<CallbackOutcome>;
    readonly reload: Effect.Effect<void>;
    readonly api: AccountApi;
  }
>()("zotlit/account/Account") {}

interface AccountOptions {
  readonly vaultId: string;
  readonly clientVersion: string;
  readonly config: Effect.Effect<CloudConfig>;
}

interface Session {
  readonly config: CloudConfig;
  readonly token: Redacted.Redacted;
  readonly expiresAt: number;
}

interface UnsettledRefreshes {
  readonly count: number;
  readonly reason: TokenFailure;
}

const tokenFailureLog = (
  operation: "exchange" | "refresh",
  { reason, status }: TokenRequestFailed,
) =>
  Effect.logWarning("An account token request failed").pipe(
    Effect.annotateLogs({
      operation,
      category: reason,
      ...(status === undefined ? {} : { status }),
    }),
  );

function failedRead(error: AccountApiError): {
  readonly failure: ReadFailure;
  readonly category: string;
  readonly status?: number;
} {
  switch (error._tag) {
    case "AccountApiFailed":
      return {
        failure: error.category === "transport" ? "connection" : "other",
        category: error.category,
        ...(error.status === undefined ? {} : { status: error.status }),
      };
    case "AccountRefreshUnsettled":
      return {
        failure: error.reason === "transport" ? "connection" : "other",
        category: "refresh",
      };
    case "AccountSignedOut":
      return { failure: "other", category: "signed-out" };
    default:
      return { failure: "other", category: "refused" };
  }
}

export const layerAccount = (options: AccountOptions) =>
  Layer.effect(
    Account,
    Effect.gen(function* () {
      const pending = yield* PendingStore;
      const tokenStore = yield* TokenStore;
      const browser = yield* Browser;
      const http = yield* HttpClient.HttpClient;
      const state = yield* SubscriptionRef.make<AccountState>(
        AccountState.SignedOut({ notice: "none" }),
      );
      const session = yield* Ref.make(Option.none<Session>());
      const unsettled = yield* Ref.make<UnsettledRefreshes>({
        count: 0,
        reason: "transport",
      });
      const tokenLock = yield* Semaphore.make(1);

      const routes = yield* pending.routes;
      yield* Effect.forEach(
        routes.filter((route) => route.vaultId === options.vaultId),
        (route) => pending.end(route.state),
        { discard: true, concurrency: 1 },
      );

      const apply = (event: AccountEvent) =>
        SubscriptionRef.modifySome(state, (current) => {
          const next = transition(current, event);
          return [Option.as(next, current), next];
        });

      const keep = Effect.fnUntraced(function* (
        config: CloudConfig,
        tokens: Tokens,
      ) {
        yield* tokenStore.write(tokens.refreshToken);
        const now = yield* Clock.currentTimeMillis;
        const kept: Session = {
          config,
          token: tokens.accessToken,
          expiresAt: now + tokens.expiresInSeconds * 1000,
        };
        yield* Ref.set(session, Option.some(kept));
        return kept;
      });

      const drop = Effect.gen(function* () {
        yield* tokenStore.clear;
        yield* Ref.set(session, Option.none());
      });

      const refresh = Effect.fnUntraced(function* (
        config: CloudConfig,
        refreshToken: Redacted.Redacted,
      ) {
        const answer = yield* Effect.result(
          refreshTokens(http, config, refreshToken),
        );
        if (Result.isSuccess(answer))
          return yield* keep(config, answer.success);
        const failure = answer.failure;
        yield* tokenFailureLog("refresh", failure);
        if (failure.oauthError === REFRESH_TOKEN_REJECTED) {
          yield* drop;
          yield* apply(AccountEvent.SessionEnded());
          return yield* AccountSignedOut.make({});
        }
        yield* Ref.update(unsettled, ({ count }) => ({
          count: count + 1,
          reason: failure.reason,
        }));
        return yield* AccountRefreshUnsettled.make({ reason: failure.reason });
      });

      const access = Effect.gen(function* () {
        const before = yield* Ref.get(unsettled);
        return yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const held = yield* Ref.get(session);
            if (Option.isNone(held)) return yield* AccountSignedOut.make({});
            const now = yield* Clock.currentTimeMillis;
            if (now < held.value.expiresAt - ACCESS_TOKEN_MARGIN_MS)
              return held.value;
            const after = yield* Ref.get(unsettled);
            if (after.count !== before.count)
              return yield* AccountRefreshUnsettled.make({
                reason: after.reason,
              });
            const refreshToken = yield* tokenStore.read;
            if (Option.isNone(refreshToken))
              return yield* AccountSignedOut.make({});
            return yield* refresh(held.value.config, refreshToken.value);
          }),
        );
      }).pipe(
        Effect.map(({ token, config }) => ({
          token,
          apiOrigin: config.apiOrigin,
        })),
        withLogCategory("account"),
      );

      const api = yield* makeAccountApi({
        http,
        clientVersion: options.clientVersion,
        access,
      });

      const load = api.me.pipe(
        Effect.map((me) => AccountEvent.AccountLoaded({ me })),
        Effect.catch((error) => {
          const { failure, category, status } = failedRead(error);
          return Effect.logWarning("Could not read the account").pipe(
            Effect.annotateLogs({
              operation: "read-account",
              category,
              ...(status === undefined ? {} : { status }),
            }),
            Effect.as(AccountEvent.AccountLoadFailed({ failure })),
          );
        }),
        Effect.flatMap((event) => apply(event)),
        withLogCategory("account"),
      );

      const reload = Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current._tag === "SignedIn") yield* load;
      }).pipe(Effect.withSpan("Account.reload"));

      const signIn = Effect.gen(function* () {
        const config = yield* options.config;
        const { state: id, verifier, challenge } = yield* newSignIn;
        const started = yield* apply(
          AccountEvent.SignInStarted({ attempt: { id, config } }),
        );
        if (Option.isNone(started)) return;
        const now = yield* Clock.currentTimeMillis;
        yield* pending.begin(
          {
            state: id,
            vaultId: options.vaultId,
            expires: now + SIGN_IN_LIFETIME_MS,
          },
          verifier,
        );
        yield* browser.open(authorizeUrl(config, { state: id, challenge }));
      }).pipe(Effect.withSpan("Account.signIn"));

      const cancelSignIn = Effect.gen(function* () {
        const before = yield* apply(AccountEvent.SignInCancelled());
        if (Option.isSome(before) && before.value._tag === "SigningIn")
          yield* pending.end(before.value.attempt.id);
      }).pipe(Effect.withSpan("Account.cancelSignIn"));

      const failed = (reason: CallbackFailure) =>
        CallbackOutcome.Failed({ reason });

      const fail = Effect.fnUntraced(function* (
        attempt: string,
        reason: CallbackFailure,
      ) {
        const live = yield* apply(
          AccountEvent.AttemptEnded({ attempt, notice: "failed" }),
        );
        return Option.isSome(live)
          ? failed(reason)
          : CallbackOutcome.Cancelled();
      });

      const receiveCallback = Effect.fn("Account.receiveCallback")(function* ({
        state: callbackState,
        code,
        error,
        iss,
      }: CallbackParams) {
        const route = callbackState
          ? yield* pending.route(callbackState)
          : Option.none();
        if (Option.isNone(route)) return failed("unknown-state");
        if (route.value.vaultId !== options.vaultId)
          return failed("other-vault");
        const current = yield* SubscriptionRef.get(state);
        if (
          current._tag !== "SigningIn" ||
          current.attempt.id !== route.value.state
        )
          return failed("unknown-state");
        const { id, config } = current.attempt;
        const now = yield* Clock.currentTimeMillis;
        if (now >= route.value.expires) {
          yield* pending.end(id);
          return yield* fail(id, "expired");
        }
        if (iss !== config.issuer) return failed("issuer");
        const verifier = yield* pending.verifier(id);
        yield* pending.end(id);
        if (error === "access_denied") {
          yield* apply(
            AccountEvent.AttemptEnded({ attempt: id, notice: "cancelled" }),
          );
          return CallbackOutcome.Cancelled();
        }
        if (error || !code || Option.isNone(verifier))
          return yield* fail(id, "refused");
        const tokens = yield* Effect.result(
          exchangeCode(http, config, { code, verifier: verifier.value }),
        );
        if (Result.isFailure(tokens)) {
          yield* tokenFailureLog("exchange", tokens.failure);
          return yield* fail(id, "exchange");
        }
        const signedIn = yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const live = yield* apply(
              AccountEvent.AttemptSucceeded({ attempt: id }),
            );
            if (Option.isSome(live)) yield* keep(config, tokens.success);
            return Option.isSome(live);
          }),
        );
        if (!signedIn) return CallbackOutcome.Cancelled();
        yield* load;
        return CallbackOutcome.SignedIn();
      }, withLogCategory("account"));

      return Account.of({
        state: SubscriptionRef.get(state),
        changes: SubscriptionRef.changes(state),
        signIn,
        cancelSignIn,
        receiveCallback,
        reload,
        api,
      });
    }),
  );
