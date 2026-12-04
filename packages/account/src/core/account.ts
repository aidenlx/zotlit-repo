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
  revokeRefreshToken,
} from "./oauth.ts";
import { Browser, PendingStore, TokenStore } from "./ports.ts";
import type { StoredSession } from "./session-record.ts";
import { sessionText, storedSession } from "./session-record.ts";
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

export class Account extends Context.Service<
  Account,
  {
    readonly state: Effect.Effect<AccountState>;
    readonly changes: Stream.Stream<AccountState>;
    readonly signIn: Effect.Effect<void>;
    readonly cancelSignIn: Effect.Effect<void>;
    receiveCallback(params: CallbackParams): Effect.Effect<CallbackOutcome>;
    readonly reload: Effect.Effect<void>;
    readonly signOut: Effect.Effect<void>;
    readonly api: AccountApi;
  }
>()("zotlit/account/Account") {}

interface AccountOptions {
  readonly vaultId: string;
  readonly clientVersion: string;
  readonly config: Effect.Effect<CloudConfig>;
}

interface Access {
  readonly token: Redacted.Redacted;
  readonly expiresAt: number;
}

interface Session {
  readonly config: CloudConfig;
  readonly access: Option.Option<Access>;
}

interface UnsettledRefreshes {
  readonly count: number;
  readonly reason: TokenFailure;
  readonly open: boolean;
}

const tokenFailureLog = (
  operation: "exchange" | "refresh" | "revoke",
  { reason, status }: TokenRequestFailed,
) =>
  Effect.logWarning("An account token request failed").pipe(
    Effect.annotateLogs({
      operation,
      category: reason,
      ...(status === undefined ? {} : { status }),
    }),
  );

const storeFailureLog = (operation: "save" | "clear") =>
  Effect.logWarning("Could not change the stored account session").pipe(
    Effect.annotateLogs({ operation }),
  );

const ofIssuer = (
  record: Option.Option<Option.Option<StoredSession>>,
  { issuer }: CloudConfig,
) =>
  Option.filter(Option.flatten(record), (stored) => stored.issuer === issuer);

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
        open: false,
      });
      const tokenLock = yield* Semaphore.make(1);
      const page = yield* Ref.make(Option.none<string>());
      const pageLock = yield* Semaphore.make(1);

      const closePage = (attempt: string) =>
        Ref.modify(page, (owner) =>
          Option.contains(owner, attempt)
            ? [true, Option.none<string>()]
            : [false, owner],
        ).pipe(
          Effect.flatMap((owned) => (owned ? browser.close : Effect.void)),
          Semaphore.withPermit(pageLock),
        );

      yield* Effect.addFinalizer(() =>
        Ref.getAndSet(page, Option.none()).pipe(
          Effect.flatMap((owner) =>
            Option.isSome(owner) ? browser.close : Effect.void,
          ),
        ),
      );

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

      const held = Effect.map(tokenStore.read, (text) =>
        Option.map(text, (record) => storedSession(record)),
      );

      const recordOf = (config: CloudConfig) =>
        Effect.map(held, (record) => ofIssuer(record, config));

      const keep = Effect.fnUntraced(function* (
        config: CloudConfig,
        tokens: Tokens,
      ) {
        const record = yield* sessionText({
          refreshToken: tokens.refreshToken,
          issuer: config.issuer,
        });
        yield* tokenStore.write(record);
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.update(unsettled, (refreshes) => ({
          ...refreshes,
          open: false,
        }));
        yield* Ref.set(
          session,
          Option.some({
            config,
            access: Option.some({
              token: tokens.accessToken,
              expiresAt: now + tokens.expiresInSeconds * 1000,
            }),
          }),
        );
        return { token: tokens.accessToken, apiOrigin: config.apiOrigin };
      });

      const drop = Effect.gen(function* () {
        yield* tokenStore.clear.pipe(
          Effect.catch(() => storeFailureLog("clear")),
        );
        yield* Ref.set(session, Option.none());
      });

      const end = Effect.gen(function* () {
        yield* drop;
        yield* apply(AccountEvent.SessionEnded());
        return yield* AccountSignedOut.make({});
      });

      const unsettle = Effect.fnUntraced(function* (reason: TokenFailure) {
        yield* Ref.update(unsettled, ({ count }) => ({
          count: count + 1,
          reason,
          open: true,
        }));
        return yield* AccountRefreshUnsettled.make({ reason });
      });

      const refresh = Effect.fnUntraced(function* (
        config: CloudConfig,
        refreshToken: Redacted.Redacted,
      ) {
        const answer = yield* Effect.result(
          refreshTokens(http, config, refreshToken),
        );
        if (Result.isFailure(answer)) {
          const failure = answer.failure;
          yield* tokenFailureLog("refresh", failure);
          if (failure.invalidGrant) return yield* end;
          return yield* unsettle(failure.reason);
        }
        const kept = yield* Effect.result(keep(config, answer.success));
        if (Result.isSuccess(kept)) return kept.success;
        yield* storeFailureLog("save");
        return yield* end;
      });

      const access = Effect.gen(function* () {
        const before = yield* Ref.get(unsettled);
        return yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const current = yield* Ref.get(session);
            if (Option.isNone(current)) return yield* AccountSignedOut.make({});
            const { config, access: usable } = current.value;
            const now = yield* Clock.currentTimeMillis;
            if (
              Option.isSome(usable) &&
              now < usable.value.expiresAt - ACCESS_TOKEN_MARGIN_MS
            )
              return { token: usable.value.token, apiOrigin: config.apiOrigin };
            const after = yield* Ref.get(unsettled);
            if (after.count !== before.count)
              return yield* AccountRefreshUnsettled.make({
                reason: after.reason,
              });
            const record = yield* recordOf(config);
            if (Option.isNone(record)) return yield* end;
            return yield* refresh(config, record.value.refreshToken);
          }),
        );
      }).pipe(withLogCategory("account"));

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

      const config = yield* options.config;
      const record = yield* held;
      const restored = ofIssuer(record, config);
      if (Option.isSome(restored)) {
        yield* Ref.set(session, Option.some({ config, access: Option.none() }));
        yield* apply(AccountEvent.SessionRestored());
        yield* Effect.forkScoped(load);
      } else if (Option.isSome(record)) {
        const cleared = yield* Effect.result(tokenStore.clear);
        yield* (
          Result.isFailure(cleared)
            ? storeFailureLog("clear")
            : Effect.logWarning(
                "Removed a stored account session that this build cannot use",
              )
        ).pipe(withLogCategory("account"));
      }

      const reload = Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current._tag === "SignedIn") yield* load;
      }).pipe(Effect.withSpan("Account.reload"));

      const signOut = Effect.gen(function* () {
        const left = yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const current = yield* Ref.get(session);
            if (Option.isNone(current)) return Option.none();
            const { config } = current.value;
            const record = yield* recordOf(config);
            const cleared = yield* Effect.result(tokenStore.clear);
            if (Result.isFailure(cleared)) {
              yield* storeFailureLog("clear");
              return Option.none();
            }
            yield* Ref.set(session, Option.none());
            yield* apply(AccountEvent.SignOutRequested());
            const { open } = yield* Ref.get(unsettled);
            return open
              ? Option.none()
              : Option.map(record, ({ refreshToken }) => ({
                  config,
                  refreshToken,
                }));
          }),
        );
        if (Option.isNone(left)) return;
        const { config, refreshToken } = left.value;
        yield* revokeRefreshToken(http, config, refreshToken).pipe(
          Effect.catch((failure) => tokenFailureLog("revoke", failure)),
        );
      }).pipe(Effect.withSpan("Account.signOut"), withLogCategory("account"));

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
        const opened = yield* Semaphore.withPermit(pageLock)(
          Ref.set(page, Option.some(id)).pipe(
            Effect.andThen(
              browser.open(authorizeUrl(config, { state: id, challenge })),
            ),
            Effect.tapError(() => Ref.set(page, Option.none())),
            Effect.result,
          ),
        );
        if (Result.isSuccess(opened)) return;
        yield* pending.end(id);
        yield* apply(
          AccountEvent.AttemptEnded({ attempt: id, notice: "failed" }),
        );
        yield* Effect.logWarning("Could not open the sign-in page");
      }).pipe(Effect.withSpan("Account.signIn"), withLogCategory("account"));

      const cancelSignIn = Semaphore.withPermit(tokenLock)(
        Effect.gen(function* () {
          const before = yield* apply(AccountEvent.SignInCancelled());
          if (Option.isNone(before) || before.value._tag !== "SigningIn")
            return Option.none();
          const { id } = before.value.attempt;
          yield* pending.end(id);
          return Option.some(id);
        }),
      ).pipe(
        Effect.flatMap((cancelled) =>
          Option.isSome(cancelled) ? closePage(cancelled.value) : Effect.void,
        ),
        Effect.withSpan("Account.cancelSignIn"),
      );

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
          : CallbackOutcome.Withdrawn();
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
          yield* closePage(id);
          return yield* fail(id, "expired");
        }
        if (iss !== config.issuer) return failed("issuer");
        const verifier = yield* pending.verifier(id);
        yield* pending.end(id);
        yield* closePage(id);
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
        const kept = yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const waiting = yield* SubscriptionRef.get(state);
            if (waiting._tag !== "SigningIn" || waiting.attempt.id !== id)
              return "cancelled";
            const saved = yield* Effect.result(keep(config, tokens.success));
            if (Result.isFailure(saved)) return "unsaved";
            yield* apply(AccountEvent.AttemptSucceeded({ attempt: id }));
            return "signed-in";
          }),
        );
        if (kept === "unsaved") {
          yield* storeFailureLog("save");
          return yield* fail(id, "store");
        }
        if (kept === "cancelled") return CallbackOutcome.Withdrawn();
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
        signOut,
        api,
      });
    }),
  );
