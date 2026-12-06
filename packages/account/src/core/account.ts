import type { Stream } from "effect";
import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberHandle,
  Layer,
  Option,
  Redacted,
  Ref,
  Result,
  Semaphore,
  SubscriptionRef,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { HttpClient } from "effect/http";

import {
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
} from "@zotlit/cloud-contract";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import type { AccountApi, AccountApiError } from "./api.ts";
import { makeAccountApi } from "./api.ts";
import type { CloudConfig, CloudPage } from "./cloud.ts";
import { cloudPageUrl } from "./cloud.ts";
import type { DeviceCode, TokenRequestFailed, Tokens } from "./oauth.ts";
import { oauthClient } from "./oauth.ts";
import type { BrowserOpenFailed, PageEnd } from "./ports.ts";
import { Browser, PendingStore, RevocationStore, TokenStore } from "./ports.ts";
import type { Revocation, StoredSession } from "./session-record.ts";
import {
  revocationsOf,
  revocationsText,
  sessionText,
  storedSession,
} from "./session-record.ts";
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
const SLOW_DOWN_MS = 5 * 1000;
const MAX_BACKOFF_MS = 60 * 1000;

const keepsWaiting = ({ status }: TokenRequestFailed) =>
  status === undefined || status === 429 || status >= 500;

export class Account extends Context.Service<
  Account,
  {
    readonly state: Effect.Effect<AccountState>;
    readonly changes: Stream.Stream<AccountState>;
    readonly signIn: Effect.Effect<void>;
    readonly signInWithCode: Effect.Effect<void>;
    readonly cancelSignIn: Effect.Effect<void>;
    readonly openCodePage: Effect.Effect<void, BrowserOpenFailed>;
    openCloudPage(page: CloudPage): Effect.Effect<void, BrowserOpenFailed>;
    receiveCallback(params: CallbackParams): Effect.Effect<CallbackOutcome>;
    receiveSignedOut(state: string | undefined): Effect.Effect<void>;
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

const tokenFailureLog = (
  operation: "exchange" | "refresh" | "revoke" | "code" | "code-token",
  { reason, status }: TokenRequestFailed,
) =>
  Effect.logWarning("An account token request failed").pipe(
    Effect.annotateLogs({
      operation,
      category: reason,
      ...(status === undefined ? {} : { status }),
    }),
  );

type RevocationOutcome = "confirmed" | "refused" | "answered" | "unanswered";

function revocationOutcome({ status }: TokenRequestFailed): RevocationOutcome {
  if (status === undefined) return "unanswered";
  if (status === 400) return "confirmed";
  return status >= 400 && status < 500 && status !== 408 && status !== 429
    ? "refused"
    : "answered";
}

const isFinal = (outcome: RevocationOutcome | undefined) =>
  outcome === "confirmed" || outcome === "refused";

interface PageOwner {
  readonly flow: "sign-in" | "sign-out" | "code";
  readonly state: string;
}

const endSessionUrl = (
  { issuer }: CloudConfig,
  idToken: Option.Option<Redacted.Redacted>,
  state: string,
) =>
  `${issuer}/oauth2/end-session?${new URLSearchParams({
    ...Option.match(idToken, {
      onNone: () => ({}),
      onSome: (token) => ({ id_token_hint: Redacted.value(token) }),
    }),
    client_id: OAUTH_CLIENT_ID,
    post_logout_redirect_uri: OAUTH_POST_LOGOUT_REDIRECT_URI,
    state,
  })}`;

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
      const revocations = yield* RevocationStore;
      const browser = yield* Browser;
      const http = yield* HttpClient.HttpClient;
      const clientFor = yield* oauthClient;
      const random = yield* SecureRandom.SecureRandom;
      const codePoll = yield* FiberHandle.make<void, never>();
      const state = yield* SubscriptionRef.make<AccountState>(
        AccountState.SignedOut({ notice: "none" }),
      );
      const session = yield* Ref.make(Option.none<Session>());
      const unsettled = yield* Ref.make(false);
      const tokenLock = yield* Semaphore.make(1);
      const revokeLock = yield* Semaphore.make(1);
      const page = yield* Ref.make(Option.none<PageOwner>());
      const ended = yield* Ref.make(new Map<string, "used" | "expired">());

      const remember = (attempt: string, how: "used" | "expired") =>
        Ref.update(ended, (known) => new Map(known).set(attempt, how));

      const closePage = (
        flow: PageOwner["flow"],
        state: string,
        end: PageEnd,
      ) =>
        Ref.modify(page, (owner) =>
          Option.exists(
            owner,
            (held) => held.flow === flow && held.state === state,
          )
            ? [true, Option.none<PageOwner>()]
            : [false, owner],
        ).pipe(
          Effect.flatMap((owned) => (owned ? browser.close(end) : Effect.void)),
        );

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const owner = yield* Ref.getAndSet(page, Option.none());
          if (Option.isSome(owner)) yield* browser.close("ended-in-plugin");
          const current = yield* SubscriptionRef.get(state);
          if (current._tag === "SigningIn")
            yield* pending.end(current.attempt.id);
        }),
      );

      const endRoutes = (
        ends: (route: { readonly expires: number }) => boolean,
      ) =>
        Effect.gen(function* () {
          const routes = yield* pending.routes;
          yield* Effect.forEach(
            routes.filter(
              (route) => route.vaultId === options.vaultId && ends(route),
            ),
            (route) => pending.end(route.state),
            { discard: true, concurrency: 1 },
          );
        });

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

      const waitingRevocations = Effect.map(revocations.read, (text) =>
        Option.match(text, { onNone: () => [], onSome: revocationsOf }),
      );

      const keepRevocations = (list: readonly Revocation[]) =>
        list.length === 0
          ? revocations.clear
          : Effect.flatMap(revocationsText(list), (text) =>
              revocations.write(text),
            );

      const queueRevocation = (entry: Revocation) =>
        Semaphore.withPermit(revokeLock)(
          Effect.flatMap(waitingRevocations, (list) =>
            keepRevocations([...list, entry]),
          ),
        );

      const revokeAt = Effect.fnUntraced(function* (
        config: CloudConfig,
        refreshToken: Redacted.Redacted,
      ) {
        const answer = yield* Effect.result(
          clientFor(config).revoke(refreshToken, {
            tokenTypeHint: "refresh_token",
          }),
        );
        if (Result.isSuccess(answer)) return "confirmed" as const;
        yield* tokenFailureLog("revoke", answer.failure);
        return revocationOutcome(answer.failure);
      });

      const settle = (config: CloudConfig) =>
        Semaphore.withPermit(revokeLock)(
          Effect.gen(function* () {
            const list = yield* waitingRevocations;
            const ofLine = list.filter(
              ({ issuer }) => issuer === config.issuer,
            );
            const outcomes = yield* Effect.forEach(
              ofLine,
              (entry) => revokeAt(config, entry.refreshToken),
              { concurrency: 1 },
            );
            yield* keepRevocations([
              ...list.filter(({ issuer }) => issuer !== config.issuer),
              ...ofLine.filter((_, index) => !isFinal(outcomes[index])),
            ]);
          }),
        );

      const keep = Effect.fnUntraced(function* (
        config: CloudConfig,
        tokens: Tokens,
      ) {
        const record = yield* sessionText({
          refreshToken: tokens.refreshToken,
          idToken: tokens.idToken,
          issuer: config.issuer,
        });
        yield* tokenStore.write(record);
        const now = yield* Clock.currentTimeMillis;
        yield* Ref.set(unsettled, false);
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
        yield* tokenStore.clear;
        yield* Ref.set(session, Option.none());
      });

      const end = Effect.gen(function* () {
        yield* drop;
        yield* apply(AccountEvent.SessionEnded());
        return yield* AccountSignedOut.make({});
      });

      const unsettle = Effect.fnUntraced(function* (reason: TokenFailure) {
        yield* Ref.set(unsettled, true);
        return yield* AccountRefreshUnsettled.make({ reason });
      });

      const refresh = Effect.fnUntraced(function* (
        config: CloudConfig,
        { refreshToken, idToken }: StoredSession,
      ) {
        const answer = yield* Effect.result(
          clientFor(config).refresh(refreshToken),
        );
        if (Result.isFailure(answer)) {
          const failure = answer.failure;
          yield* tokenFailureLog("refresh", failure);
          if (failure.invalidGrant) return yield* end;
          return yield* unsettle(failure.reason);
        }
        return yield* keep(config, {
          ...answer.success,
          idToken: Option.orElse(answer.success.idToken, () => idToken),
        });
      });

      const access = Semaphore.withPermit(tokenLock)(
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
          const record = yield* Effect.map(held, (text) =>
            Option.flatten(text),
          );
          if (Option.isNone(record)) return yield* end;
          return yield* refresh(config, record.value);
        }),
      ).pipe(withLogCategory("account"));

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
        yield* tokenStore.clear;
        yield* Effect.logWarning(
          "Removed a stored account session that this build cannot use",
        ).pipe(withLogCategory("account"));
      }
      const queue = yield* waitingRevocations;
      if (queue.some(({ issuer }) => issuer === config.issuer))
        yield* Effect.forkScoped(
          settle(config).pipe(withLogCategory("account")),
        );
      const startedAt = yield* Clock.currentTimeMillis;
      const endsAtStart = ({ expires }: { readonly expires: number }) =>
        Option.isSome(restored) || startedAt >= expires;
      yield* endRoutes(endsAtStart);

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
            yield* tokenStore.clear;
            yield* Ref.set(session, Option.none());
            const open = yield* Ref.get(unsettled);
            const sendable = open ? Option.none<StoredSession>() : record;
            if (Option.isSome(sendable))
              yield* queueRevocation({
                refreshToken: sendable.value.refreshToken,
                issuer: sendable.value.issuer,
              });
            yield* apply(AccountEvent.SignOutRequested({ notice: "none" }));
            return Option.some({
              config,
              token: Option.map(sendable, ({ refreshToken }) => refreshToken),
              hint: Option.flatMap(record, ({ idToken }) => idToken),
            });
          }),
        );
        if (Option.isNone(left)) return;
        const { config, token, hint } = left.value;
        const stateBytes = yield* random.randomBytes(16);
        const state = Base64Url.encode(stateBytes);
        yield* Ref.set(page, Option.some({ flow: "sign-out", state })).pipe(
          Effect.andThen(
            browser.endSession(endSessionUrl(config, hint, state)),
          ),
          Effect.tapError(() => Ref.set(page, Option.none())),
          Effect.ignore,
        );
        if (Option.isSome(token)) yield* settle(config);
      }).pipe(Effect.withSpan("Account.signOut"), withLogCategory("account"));

      const signIn = Effect.gen(function* () {
        const config = yield* options.config;
        const authorized = yield* Effect.result(clientFor(config).authorize);
        if (Result.isFailure(authorized)) {
          yield* Effect.logWarning(
            "The sign-in issuer is not an HTTPS address",
          );
          return;
        }
        const { url, transaction } = authorized.success;
        const id = transaction.state;
        const started = yield* apply(
          AccountEvent.SignInStarted({ attempt: { id, config } }),
        );
        if (Option.isNone(started)) return;
        yield* endRoutes(() => true);
        const now = yield* Clock.currentTimeMillis;
        yield* pending.begin(
          {
            state: id,
            vaultId: options.vaultId,
            expires: now + SIGN_IN_LIFETIME_MS,
          },
          transaction,
        );
        const opened = yield* Ref.set(
          page,
          Option.some({ flow: "sign-in", state: id }),
        ).pipe(
          Effect.andThen(browser.open(url.href)),
          Effect.tapError(() => Ref.set(page, Option.none())),
          Effect.result,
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
          Option.isSome(cancelled)
            ? closePage("sign-in", cancelled.value, "ended-in-plugin")
            : Effect.void,
        ),
        Effect.andThen(FiberHandle.clear(codePoll)),
        Effect.withSpan("Account.cancelSignIn"),
      );

      const finishSignIn = (id: string, config: CloudConfig, tokens: Tokens) =>
        Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const waiting = yield* SubscriptionRef.get(state);
            if (waiting._tag !== "SigningIn" || waiting.attempt.id !== id)
              return "cancelled" as const;
            yield* keep(config, tokens);
            yield* apply(AccountEvent.AttemptSucceeded({ attempt: id }));
            return "signed-in" as const;
          }),
        );

      const pollCode = Effect.fnUntraced(function* ({
        id,
        config,
        code,
        expiresAt,
      }: {
        readonly id: string;
        readonly config: CloudConfig;
        readonly code: DeviceCode;
        readonly expiresAt: number;
      }) {
        const client = clientFor(config);
        const end = (notice: "cancelled" | "failed" | "code-expired") =>
          apply(AccountEvent.AttemptEnded({ attempt: id, notice }));
        let waitMs = code.intervalSeconds * 1000;
        let nextMs = waitMs;
        let misses = 0;
        for (;;) {
          const left = expiresAt - (yield* Clock.currentTimeMillis);
          yield* Effect.sleep(
            Duration.millis(Math.max(0, Math.min(nextMs, left))),
          );
          if ((yield* Clock.currentTimeMillis) >= expiresAt)
            return yield* end("code-expired");
          const answer = yield* Effect.result(
            client.deviceToken(code.deviceCode),
          );
          if (Result.isSuccess(answer)) {
            const kept = yield* finishSignIn(id, config, answer.success);
            if (kept === "signed-in") yield* load;
            return;
          }
          const failure = answer.failure;
          const backsOff =
            failure.status === undefined ||
            (failure.status === 429 && failure.retryAfterMs === undefined);
          misses = backsOff ? misses + 1 : 0;
          nextMs =
            failure.retryAfterMs === undefined
              ? Math.min(waitMs * 2 ** misses, Math.max(waitMs, MAX_BACKOFF_MS))
              : Math.max(waitMs, failure.retryAfterMs);
          if (failure.deviceAnswer === "pending") continue;
          if (failure.deviceAnswer === "slow-down") {
            waitMs += SLOW_DOWN_MS;
            nextMs = waitMs;
            continue;
          }
          if (failure.deviceAnswer === "expired")
            return yield* end("code-expired");
          if (failure.deviceAnswer === "denied") return yield* end("cancelled");
          yield* tokenFailureLog("code-token", failure);
          if (!keepsWaiting(failure)) return yield* end("failed");
        }
      }, withLogCategory("account"));

      const signInWithCode = Effect.gen(function* () {
        yield* cancelSignIn;
        const config = yield* options.config;
        const idBytes = yield* random.randomBytes(16);
        const id = Base64Url.encode(idBytes);
        const started = yield* apply(
          AccountEvent.SignInStarted({ attempt: { id, config } }),
        );
        if (Option.isNone(started)) return;
        const requested = yield* Effect.result(
          clientFor(config).requestDeviceCode,
        );
        if (Result.isFailure(requested)) {
          yield* tokenFailureLog("code", requested.failure);
          yield* apply(
            AccountEvent.AttemptEnded({ attempt: id, notice: "failed" }),
          );
          return;
        }
        const code = requested.success;
        const issuedAt = yield* Clock.currentTimeMillis;
        const shown = yield* apply(
          AccountEvent.CodeIssued({
            attempt: id,
            code: {
              userCode: code.userCode,
              verificationUri: code.verificationUri,
              verificationUriComplete: code.verificationUriComplete,
            },
          }),
        );
        if (Option.isNone(shown)) return;
        yield* FiberHandle.run(
          codePoll,
          pollCode({
            id,
            config,
            code,
            expiresAt: issuedAt + code.expiresInSeconds * 1000,
          }).pipe(Effect.ensuring(closePage("code", id, "ended-in-plugin"))),
        );
      }).pipe(
        Effect.withSpan("Account.signInWithCode"),
        withLogCategory("account"),
      );

      const openCodePage = Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state);
        if (current._tag !== "SigningIn" || current.attempt.code === undefined)
          return;
        const { id, code } = current.attempt;
        yield* Ref.set(page, Option.some({ flow: "code", state: id })).pipe(
          Effect.andThen(browser.open(code.verificationUriComplete)),
          Effect.tapError(() =>
            Ref.update(page, (owner) =>
              Option.exists(
                owner,
                (held) => held.flow === "code" && held.state === id,
              )
                ? Option.none()
                : owner,
            ),
          ),
        );
      }).pipe(Effect.withSpan("Account.openCodePage"));

      const openCloudPage = Effect.fn("Account.openCloudPage")(function* (
        cloudPage: CloudPage,
      ) {
        const current = yield* Ref.get(session);
        if (Option.isNone(current)) return;
        yield* browser.open(cloudPageUrl(current.value.config, cloudPage));
      });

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

      const receiveCallback = Effect.fn("Account.receiveCallback")(function* (
        params: CallbackParams,
      ) {
        const callbackState = params.state;
        const route = callbackState
          ? yield* pending.route(callbackState)
          : Option.none();
        if (Option.isNone(route)) {
          const known = callbackState
            ? Option.fromUndefinedOr((yield* Ref.get(ended)).get(callbackState))
            : Option.none();
          return failed(
            Option.getOrElse(known, () => "unknown-state" as const),
          );
        }
        if (route.value.vaultId !== options.vaultId)
          return failed("other-vault");
        const resumed = yield* apply(
          AccountEvent.SignInStarted({
            attempt: { id: route.value.state, config: yield* options.config },
          }),
        );
        if (Option.isSome(resumed))
          yield* Ref.set(
            page,
            Option.some({ flow: "sign-in", state: route.value.state }),
          );
        const current = yield* SubscriptionRef.get(state);
        if (
          current._tag !== "SigningIn" ||
          current.attempt.id !== route.value.state
        )
          return failed("unknown-state");
        const { id, config } = current.attempt;
        const client = clientFor(config);
        const now = yield* Clock.currentTimeMillis;
        if (now >= route.value.expires) {
          yield* pending.end(id);
          yield* remember(id, "expired");
          yield* closePage("sign-in", id, "returned-by-link");
          return yield* fail(id, "expired");
        }
        const consume = Effect.all(
          [
            pending.end(id),
            remember(id, "used"),
            closePage("sign-in", id, "returned-by-link"),
          ],
          { concurrency: 1 },
        );
        const transaction = yield* pending.transaction(id);
        if (Option.isNone(transaction)) {
          yield* consume;
          return yield* fail(id, "refused");
        }
        const checked = yield* Effect.result(
          client.checkCallback(transaction.value, params),
        );
        if (
          Result.isFailure(checked) &&
          checked.failure._tag === "CallbackRejected" &&
          (checked.failure.reason === "missingIssuer" ||
            checked.failure.reason === "issuerMismatch")
        )
          return failed("issuer");
        yield* consume;
        if (Result.isFailure(checked)) {
          if (
            checked.failure._tag === "AuthorizationRefused" &&
            checked.failure.accessDenied
          ) {
            yield* apply(
              AccountEvent.AttemptEnded({ attempt: id, notice: "cancelled" }),
            );
            return CallbackOutcome.Cancelled();
          }
          return yield* fail(id, "refused");
        }
        const tokens = yield* Effect.result(
          client.exchangeCode({
            code: checked.success,
            codeVerifier: transaction.value.codeVerifier,
            redirectUri: transaction.value.redirectUri,
          }),
        );
        if (Result.isFailure(tokens)) {
          yield* tokenFailureLog("exchange", tokens.failure);
          return yield* fail(id, "exchange");
        }
        const kept = yield* finishSignIn(id, config, tokens.success);
        if (kept === "cancelled") return CallbackOutcome.Withdrawn();
        yield* load;
        return CallbackOutcome.SignedIn();
      }, withLogCategory("account"));

      const receiveSignedOut = (signedOutState: string | undefined) =>
        (signedOutState
          ? closePage("sign-out", signedOutState, "returned-by-link")
          : Effect.void
        ).pipe(Effect.withSpan("Account.receiveSignedOut"));

      return Account.of({
        state: SubscriptionRef.get(state),
        changes: SubscriptionRef.changes(state),
        signIn,
        signInWithCode,
        cancelSignIn,
        openCodePage,
        openCloudPage,
        receiveCallback,
        receiveSignedOut,
        reload,
        signOut,
        api,
      });
    }),
  ).pipe(Layer.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
