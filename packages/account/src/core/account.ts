import {
  Clock,
  Context,
  Duration,
  Effect,
  Equivalence,
  FiberHandle,
  Layer,
  Option,
  Redacted,
  Result,
  Schedule,
  Semaphore,
  Stream,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { HttpClient } from "effect/http";

import {
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
} from "@zotlit/cloud-contract";
import type { Me } from "@zotlit/cloud-contract";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { AccountApi, AccountApiError } from "./api.ts";
import { makeAccountApi } from "./api.ts";
import type { CloudConfig, CloudPage } from "./cloud.ts";
import { cloudPageUrl } from "./cloud.ts";
import type { AttemptEnd } from "./ended.ts";
import { EndedEvent, EndedMachine, endOf } from "./ended.ts";
import type { DeviceCode, TokenRequestFailed, Tokens } from "./oauth.ts";
import { isSecureIssuer, oauthClient } from "./oauth.ts";
import type { PageEnd } from "./ports.ts";
import {
  Browser,
  BrowserOpenFailed,
  Online,
  PendingStore,
  RevocationStore,
  TokenStore,
} from "./ports.ts";
import type { Revocation, StoredSession } from "./session-record.ts";
import {
  revocationsOf,
  revocationsText,
  sessionText,
  storedSession,
} from "./session-record.ts";
import type { PageOwner } from "./sheet.ts";
import { SheetEvent, SheetMachine } from "./sheet.ts";
import { SignOutEvent, SignOutMachine } from "./sign-out.ts";
import type {
  AccountState,
  CallbackFailure,
  CallbackParams,
  TokenFailure,
} from "./state.ts";
import {
  AccountEvent,
  AccountMachine,
  accountStateOf,
  AccountRefreshUnsettled,
  AccountRefused,
  AccountSignedOut,
  CallbackOutcome,
  Warning,
} from "./state.ts";
import type { Access, TokensState } from "./tokens.ts";
import {
  Mark,
  markOf,
  RESEND_WINDOW_MS,
  TokensEvent,
  TokensMachine,
} from "./tokens.ts";

const SIGN_IN_LIFETIME_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_MARGIN_MS = 30 * 1000;
const SLOW_DOWN_MS = 5 * 1000;
const MAX_BACKOFF_MS = 60 * 1000;

export class Account extends Context.Service<
  Account,
  {
    readonly state: Effect.Effect<AccountState>;
    readonly changes: Stream.Stream<AccountState>;
    readonly signIn: Effect.Effect<void>;
    readonly continueSignIn: Effect.Effect<void>;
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

const lostAnswerBackoff = (waitMs: number) =>
  Schedule.exponential(Duration.millis(waitMs * 2)).pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(
        Duration.min(
          duration,
          Duration.millis(Math.max(waitMs, MAX_BACKOFF_MS)),
        ),
      ),
    ),
  );

const isLostPoll = ({
  reason,
  status,
  refusal,
  deviceAnswer,
}: TokenRequestFailed) =>
  reason === "transport" ||
  (status !== undefined &&
    status >= 500 &&
    refusal === undefined &&
    deviceAnswer === undefined);

const tokenFailureLog = (
  operation: "exchange" | "refresh" | "revoke" | "code" | "code-token",
  { reason, status, refusal }: TokenRequestFailed,
) =>
  Effect.logWarning("An account token request failed").pipe(
    Effect.annotateLogs({
      operation,
      category: reason,
      ...(status === undefined ? {} : { status }),
      ...(refusal === undefined ? {} : { code: refusal.code }),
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

const sameToken = Redacted.makeEquivalence(Equivalence.strictEqual<string>());

const sameEntry = (a: Revocation, b: Revocation) =>
  a.issuer === b.issuer && sameToken(a.refreshToken, b.refreshToken);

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
  readonly warning: Warning;
  readonly category: string;
  readonly status?: number;
  readonly code?: string;
} {
  switch (error._tag) {
    case "AccountApiFailed":
      return {
        warning:
          error.category === "transport"
            ? Warning.Connection()
            : Warning.Other(),
        category: error.category,
        ...(error.status === undefined ? {} : { status: error.status }),
      };
    case "AccountRefreshUnsettled":
      return {
        warning:
          error.reason === "transport" ? Warning.Connection() : Warning.Other(),
        category: "refresh",
      };
    case "AccountRefused": {
      const { kind, code, retryAt } = error.refusal;
      return {
        warning:
          kind === "limit"
            ? Warning.TooMany({ retryAt, wait: "running" })
            : Warning.Unavailable({ retryAt, wait: "running" }),
        category: kind,
        code,
      };
    }
    case "UpgradeRequired":
      return { warning: Warning.UpdateRequired(), category: "upgrade" };
    case "AccountSignedOut":
      return { warning: Warning.Other(), category: "signed-out" };
    default:
      return { warning: Warning.Other(), category: "refused" };
  }
}

const retryAtOf = (warning: Warning) =>
  warning._tag === "TooMany" || warning._tag === "Unavailable"
    ? Option.some(warning.retryAt)
    : Option.none();

export const layerAccount = (options: AccountOptions) =>
  Layer.effect(
    Account,
    Effect.gen(function* () {
      const pending = yield* PendingStore;
      const tokenStore = yield* TokenStore;
      const revocations = yield* RevocationStore;
      const browser = yield* Browser;
      const online = yield* Online;
      const http = yield* HttpClient.HttpClient;
      const clientFor = yield* oauthClient;
      const random = yield* SecureRandom.SecureRandom;
      const codePoll = yield* FiberHandle.make<void, never>();
      const retryWait = yield* FiberHandle.make<void, never>();
      const codeWait = yield* FiberHandle.make<void, never>();
      const renewalWait = yield* FiberHandle.make<void, never>();
      const machine = yield* run(AccountMachine);
      const session = yield* run(TokensMachine);
      const signingOut = yield* run(SignOutMachine);
      const sheet = yield* run(SheetMachine);
      const ended = yield* run(EndedMachine);
      const tokenLock = yield* Semaphore.make(1);
      const queueLock = yield* Semaphore.make(1);
      const settleLock = yield* Semaphore.make(1);

      const state = Effect.zipWith(
        machine.state,
        signingOut.state,
        (row, vault) => accountStateOf(row, vault),
      );
      const changes = Stream.zipLatestWith(
        machine.changes,
        signingOut.changes,
        (row, vault) => accountStateOf(row, vault),
      ).pipe(Stream.changes);

      yield* Effect.forkScoped(
        Stream.runForEach(browser.closedByUser, () =>
          Effect.option(sheet.send(SheetEvent.AndroidBack())),
        ),
      );

      const remember = (
        attempt: string,
        end: Exclude<AttemptEnd, "cancelled"> | "withdrawn",
      ) => Effect.option(ended.send(EndedEvent.ACallback({ attempt, end })));

      const openPage = (owner: PageOwner) =>
        Effect.option(sheet.send(SheetEvent.PageOpened(owner)));

      const forgetPage = (owner: PageOwner) =>
        Effect.option(sheet.send(SheetEvent.PageClosed(owner)));

      const closePage = (owner: PageOwner, end: PageEnd) =>
        forgetPage(owner).pipe(
          Effect.flatMap((closed) =>
            Option.isSome(closed) ? browser.close(end) : Effect.void,
          ),
        );

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const owner = yield* sheet.state;
          if (owner._tag === "Open") yield* closePage(owner, "ended-in-plugin");
          const current = yield* machine.state;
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

      const apply = (event: AccountEvent) => Effect.option(machine.send(event));

      const newAttemptId = Effect.map(random.randomBytes(16), (bytes) =>
        Base64Url.encode(bytes),
      );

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
        Semaphore.withPermit(settleLock)(
          Effect.gen(function* () {
            const sent = yield* Semaphore.withPermit(queueLock)(
              Effect.map(waitingRevocations, (list) =>
                list.filter(({ issuer }) => issuer === config.issuer),
              ),
            );
            const outcomes = yield* Effect.forEach(
              sent,
              (entry) => revokeAt(config, entry.refreshToken),
              { concurrency: 1 },
            );
            const settled = sent.filter((_, index) => isFinal(outcomes[index]));
            yield* Semaphore.withPermit(queueLock)(
              Effect.gen(function* () {
                const list = yield* waitingRevocations;
                const left = list.filter(
                  (entry) => !settled.some((done) => sameEntry(done, entry)),
                );
                yield* keepRevocations(left);
                if (!left.some(({ issuer }) => issuer === config.issuer))
                  yield* Effect.option(
                    signingOut.send(SignOutEvent.RevocationSettled()),
                  );
              }),
            );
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
          unsettled: Option.none(),
        });
        yield* tokenStore.write(record);
        const now = yield* Clock.currentTimeMillis;
        return {
          token: tokens.accessToken,
          expiresAt: now + tokens.expiresInSeconds * 1000,
        } satisfies Access;
      });

      const dropTokens = (event: AccountEvent) =>
        Effect.gen(function* () {
          yield* tokenStore.clear;
          yield* apply(event);
          yield* FiberHandle.clear(retryWait);
          return yield* AccountSignedOut.make({});
        });

      const signedOutByServer = dropTokens(AccountEvent.SessionEndedByServer());

      const end = Effect.andThen(
        Effect.option(session.send(TokensEvent.SessionEndedByServer())),
        signedOutByServer,
      );

      const renewalLost = dropTokens(AccountEvent.RenewalLost());

      const passHalfWindow = Effect.gen(function* () {
        const next = yield* Effect.option(
          session.send(TokensEvent.HalfWindowPasses()),
        );
        if (Option.exists(next, ({ _tag }) => _tag === "None"))
          yield* Effect.ignore(renewalLost);
        return next;
      }).pipe(withLogCategory("account"));

      const windowOpen = Effect.fnUntraced(function* (
        mark: Mark,
        whileOpen: (left: Duration.Duration) => Effect.Effect<unknown> = () =>
          Effect.void,
      ) {
        if (mark._tag === "Settled" || mark.window === "passed") return true;
        const now = yield* Clock.currentTimeMillis;
        const left = mark.firstSentAt + RESEND_WINDOW_MS - now;
        if (left > 0) {
          yield* whileOpen(Duration.millis(left));
          return true;
        }
        const next = yield* passHalfWindow;
        return !Option.exists(next, ({ _tag }) => _tag === "None");
      });

      const holdMark = (mark: Mark) =>
        windowOpen(mark, (left) =>
          FiberHandle.run(
            renewalWait,
            Effect.asVoid(Effect.andThen(Effect.sleep(left), passHalfWindow)),
          ),
        );

      const lost = (next: Option.Option<TokensState>) =>
        Option.exists(next, ({ _tag }) => _tag === "None")
          ? renewalLost
          : Effect.void;

      const unsettle = Effect.fnUntraced(function* (
        config: CloudConfig,
        stored: StoredSession,
        lostSend: { readonly sentAt: number; readonly reason: TokenFailure },
      ) {
        const { sentAt, reason } = lostSend;
        const next = yield* Effect.option(
          session.send(TokensEvent.NoAnswer({ sentAt })),
        );
        yield* lost(next);
        const mark = Option.map(next, (state) => markOf(state));
        if (Option.isSome(mark) && mark.value._tag === "Unsettled") {
          const { firstSentAt } = mark.value;
          const record = yield* sessionText({
            ...stored,
            issuer: config.issuer,
            unsettled: Option.some({ firstSentAt }),
          });
          yield* tokenStore.write(record);
          if (!(yield* holdMark(mark.value)))
            return yield* AccountSignedOut.make({});
        }
        return yield* AccountRefreshUnsettled.make({ reason });
      });

      const refresh = Effect.fnUntraced(function* (
        config: CloudConfig,
        stored: StoredSession,
      ) {
        const { refreshToken, idToken } = stored;
        const sentAt = yield* Clock.currentTimeMillis;
        const answer = yield* Effect.result(
          clientFor(config).refresh(refreshToken),
        );
        if (Result.isFailure(answer)) {
          const failure = answer.failure;
          yield* tokenFailureLog("refresh", failure);
          if (failure.invalidGrant) return yield* end;
          if (failure.refusal !== undefined) {
            const next = yield* Effect.option(
              session.send(TokensEvent.RefreshRefused()),
            );
            yield* lost(next);
            return yield* AccountRefused.make({ refusal: failure.refusal });
          }
          return yield* unsettle(config, stored, {
            sentAt,
            reason: failure.reason,
          });
        }
        const kept = yield* keep(config, {
          ...answer.success,
          idToken: Option.orElse(answer.success.idToken, () => idToken),
        });
        yield* Effect.option(
          session.send(TokensEvent.TokenAnswered({ access: kept })),
        );
        yield* FiberHandle.clear(renewalWait);
        return { token: kept.token, apiOrigin: config.apiOrigin };
      });

      const refreshHeld = Effect.fnUntraced(function* (config: CloudConfig) {
        const record = yield* Effect.map(held, (text) => Option.flatten(text));
        if (Option.isNone(record)) return yield* end;
        return yield* refresh(config, record.value);
      });

      const unsent = (reason: TokenFailure) =>
        Effect.logWarning("An account refresh was not sent").pipe(
          Effect.annotateLogs({ operation: "refresh", category: reason }),
          Effect.andThen(AccountRefreshUnsettled.make({ reason })),
        );

      const notSent = Effect.fnUntraced(function* (config: CloudConfig) {
        if (!isSecureIssuer(config.issuer)) return yield* unsent("insecure");
        if (!(yield* online)) return yield* unsent("transport");
      });

      const forcedRefresh = Semaphore.withPermit(tokenLock)(
        Effect.gen(function* () {
          const current = yield* session.state;
          if (current._tag === "Valid") yield* notSent(current.config);
          const next = yield* Effect.option(
            session.send(TokensEvent.MeUnauthorized()),
          );
          if (Option.isNone(next)) return false;
          if (next.value._tag === "None") return yield* signedOutByServer;
          if (next.value._tag !== "Expired") return false;
          yield* refreshHeld(next.value.config);
          return true;
        }).pipe(Effect.uninterruptible),
      ).pipe(withLogCategory("account"));

      const access = Semaphore.withPermit(tokenLock)(
        Effect.gen(function* () {
          const current = yield* session.state;
          if (current._tag === "None") return yield* AccountSignedOut.make({});
          const { config } = current;
          if (current._tag === "Valid") {
            const now = yield* Clock.currentTimeMillis;
            if (now < current.access.expiresAt - ACCESS_TOKEN_MARGIN_MS)
              return {
                token: current.access.token,
                apiOrigin: config.apiOrigin,
              };
            yield* Effect.option(
              session.send(TokensEvent.AccessTokenAExpires()),
            );
          }
          yield* notSent(config);
          const before = yield* session.state;
          if (!(yield* windowOpen(markOf(before))))
            return yield* AccountSignedOut.make({});
          const sent = yield* Effect.option(
            session.send(TokensEvent.RefreshSent()),
          );
          if (Option.isNone(sent) && (yield* session.state)._tag === "None")
            return yield* AccountSignedOut.make({});
          return yield* refreshHeld(config);
        }).pipe(Effect.uninterruptible),
      ).pipe(withLogCategory("account"));

      const requests = yield* makeAccountApi({
        http,
        clientVersion: options.clientVersion,
        access,
      });

      const readAnswered = Effect.option(
        session.send(TokensEvent.MeAnswered()),
      );

      const me: Effect.Effect<Me, AccountApiError> = Effect.suspend(() =>
        requests.me.pipe(
          Effect.tap(() => readAnswered),
          Effect.catch((error) => {
            if (error._tag !== "Unauthorized")
              return Effect.andThen(
                error._tag === "AccountSignedOut" ||
                  error._tag === "AccountRefreshUnsettled"
                  ? Effect.void
                  : readAnswered,
                Effect.fail(error),
              );
            return Effect.flatMap(forcedRefresh, (refreshed) =>
              refreshed ? me : Effect.fail(error),
            );
          }),
        ),
      );

      const api: AccountApi = { me };

      const waitUntil = (retryAt: number, ended: AccountEvent) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          yield* Effect.sleep(Duration.millis(Math.max(0, retryAt - now)));
          yield* apply(ended);
        });

      const readFor = (session: string) =>
        api.me.pipe(
          Effect.map((read) =>
            AccountEvent.AccountLoaded({ session, me: read }),
          ),
          Effect.catch((error) => {
            const { warning, category, status, code } = failedRead(error);
            return Effect.logWarning("Could not read the account").pipe(
              Effect.annotateLogs({
                operation: "read-account",
                category,
                ...(status === undefined ? {} : { status }),
                ...(code === undefined ? {} : { code }),
              }),
              Effect.as(AccountEvent.AccountLoadFailed({ session, warning })),
            );
          }),
          Effect.flatMap((event) =>
            Effect.flatMap(apply(event), (applied) =>
              event._tag === "AccountLoadFailed" && Option.isSome(applied)
                ? Option.match(retryAtOf(event.warning), {
                    onNone: () => Effect.void,
                    onSome: (retryAt) =>
                      Effect.asVoid(
                        FiberHandle.run(
                          retryWait,
                          waitUntil(
                            retryAt,
                            AccountEvent.RetryTimePasses({ retryAt }),
                          ),
                        ),
                      ),
                  })
                : Effect.void,
            ),
          ),
        );

      const load = Effect.flatMap(machine.state, (current) =>
        current._tag === "SignedIn" ? readFor(current.session) : Effect.void,
      ).pipe(withLogCategory("account"));

      const config = yield* options.config;
      const record = yield* held;
      const restored = ofIssuer(record, config);
      if (Option.isSome(restored)) {
        const mark = Option.match(restored.value.unsettled, {
          onNone: () => Mark.Settled(),
          onSome: ({ firstSentAt }) =>
            Mark.Unsettled({ firstSentAt, window: "inside" }),
        });
        yield* Effect.option(
          session.send(TokensEvent.SessionRestored({ config, mark })),
        );
        const sessionId = yield* newAttemptId;
        yield* apply(AccountEvent.SessionRestored({ session: sessionId }));
        if (yield* holdMark(mark)) yield* Effect.forkScoped(load);
      } else if (Option.isSome(record)) {
        yield* tokenStore.clear;
        yield* Effect.logWarning(
          "Removed a stored account session that this build cannot use",
        ).pipe(withLogCategory("account"));
      }
      const queue = yield* waitingRevocations;
      if (queue.some(({ issuer }) => issuer === config.issuer)) {
        yield* Effect.option(
          signingOut.send(SignOutEvent.RevocationsRestored()),
        );
        yield* Effect.forkScoped(
          settle(config).pipe(withLogCategory("account")),
        );
      }
      const startedAt = yield* Clock.currentTimeMillis;
      const endsAtStart = ({ expires }: { readonly expires: number }) =>
        Option.isSome(restored) || startedAt >= expires;
      yield* endRoutes(endsAtStart);
      const withdrawnRoutes = (yield* pending.routes).filter(
        (route) => route.vaultId === options.vaultId && route.withdrawn,
      );
      if (withdrawnRoutes.length > 0)
        yield* Effect.option(
          ended.send(
            EndedEvent.ObsidianRestarts({
              withdrawn: withdrawnRoutes.map((route) => route.state),
            }),
          ),
        );

      const reload = Effect.gen(function* () {
        const checking = yield* apply(AccountEvent.YouCheckAgain());
        if (Option.isSome(checking)) yield* load;
      }).pipe(Effect.withSpan("Account.reload"));

      const signOut = Effect.gen(function* () {
        const left = yield* Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const current = yield* session.state;
            if (current._tag === "None") return Option.none();
            const { config } = current;
            const mark = markOf(current);
            const record = yield* recordOf(config);
            yield* tokenStore.clear;
            yield* Effect.option(session.send(TokensEvent.SignOutRequested()));
            const entry = Option.filter(record, () => mark._tag === "Settled");
            const vault = yield* Semaphore.withPermit(queueLock)(
              Effect.gen(function* () {
                if (Option.isSome(entry)) {
                  const list = yield* waitingRevocations;
                  yield* keepRevocations([
                    ...list,
                    {
                      refreshToken: entry.value.refreshToken,
                      issuer: entry.value.issuer,
                    },
                  ]);
                }
                return yield* Effect.option(
                  signingOut.send(SignOutEvent.SignOutRequested({ mark })),
                );
              }),
            );
            const queued = Option.exists(
              vault,
              ({ _tag }) => _tag === "Queued",
            );
            yield* apply(AccountEvent.SignOutRequested());
            yield* FiberHandle.clear(retryWait);
            return Option.some({
              config,
              queued,
              hint: Option.flatMap(record, ({ idToken }) => idToken),
            });
          }),
        );
        if (Option.isNone(left)) return;
        const { config, queued, hint } = left.value;
        const owner = {
          flow: "sign-out",
          state: yield* newAttemptId,
        } as const;
        yield* openPage(owner).pipe(
          Effect.andThen(
            browser.endSession(endSessionUrl(config, hint, owner.state)),
          ),
          Effect.tapError(() => forgetPage(owner)),
          Effect.ignore,
        );
        if (queued) yield* settle(config);
      }).pipe(Effect.withSpan("Account.signOut"), withLogCategory("account"));

      const openSignInPage = Effect.fnUntraced(function* (
        id: string,
        url: Option.Option<URL>,
      ) {
        const owner = { flow: "sign-in", state: id } as const;
        const opened = yield* Option.match(url, {
          onNone: () => Effect.fail(BrowserOpenFailed.make({})),
          onSome: (page) =>
            openPage(owner).pipe(
              Effect.andThen(browser.open(page.href)),
              Effect.tapError(() => forgetPage(owner)),
            ),
        }).pipe(Effect.result);
        if (Result.isSuccess(opened)) return;
        yield* pending.end(id);
        yield* apply(
          AccountEvent.AttemptEnded({ attempt: id, notice: "failed" }),
        );
        yield* Effect.logWarning("Could not open the sign-in page");
      });

      const signIn = Effect.gen(function* () {
        const config = yield* options.config;
        const authorized = yield* Effect.result(clientFor(config).authorize);
        if (Result.isFailure(authorized)) {
          const id = yield* newAttemptId;
          const started = yield* apply(
            AccountEvent.SignInStarted({ attempt: id, config, via: "browser" }),
          );
          if (Option.isNone(started)) return;
          yield* apply(
            AccountEvent.AttemptEnded({ attempt: id, notice: "failed" }),
          );
          yield* Effect.logWarning(
            "The sign-in issuer is not an HTTPS address",
          );
          return;
        }
        const { url, transaction } = authorized.success;
        const id = transaction.state;
        const started = yield* apply(
          AccountEvent.SignInStarted({ attempt: id, config, via: "browser" }),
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
        yield* openSignInPage(id, Option.some(url));
      }).pipe(Effect.withSpan("Account.signIn"), withLogCategory("account"));

      const continueSignIn = Effect.gen(function* () {
        const current = yield* machine.state;
        if (
          current._tag !== "SigningIn" ||
          current.attempt.via._tag !== "Browser"
        )
          return;
        const { id, config } = current.attempt;
        const transaction = yield* pending.transaction(id);
        const url = yield* Effect.transposeOption(
          Option.map(transaction, (held) =>
            clientFor(config).authorizeUrl(held),
          ),
        );
        yield* openSignInPage(id, url);
      }).pipe(
        Effect.withSpan("Account.continueSignIn"),
        withLogCategory("account"),
      );

      const withdraw = (id: string) =>
        Effect.all(
          [
            pending.withdraw(id),
            Effect.option(ended.send(EndedEvent.YouCancel({ attempt: id }))),
            closePage({ flow: "sign-in", state: id }, "ended-in-plugin"),
          ],
          { concurrency: 1, discard: true },
        );

      const cancelSignIn = Semaphore.withPermit(tokenLock)(
        Effect.gen(function* () {
          const current = yield* machine.state;
          if (current._tag !== "SigningIn") return;
          const { id, via } = current.attempt;
          const cancelled = yield* apply(
            AccountEvent.AttemptEnded({ attempt: id, notice: "cancelled" }),
          );
          if (Option.isSome(cancelled) && via._tag === "Browser")
            yield* withdraw(id);
        }),
      ).pipe(
        Effect.andThen(FiberHandle.clear(codePoll)),
        Effect.andThen(FiberHandle.clear(codeWait)),
        Effect.withSpan("Account.cancelSignIn"),
      );

      const finishSignIn = (id: string, config: CloudConfig, tokens: Tokens) =>
        Semaphore.withPermit(tokenLock)(
          Effect.gen(function* () {
            const waiting = yield* machine.state;
            if (waiting._tag !== "SigningIn" || waiting.attempt.id !== id)
              return "cancelled" as const;
            const kept = yield* keep(config, tokens);
            yield* Effect.option(
              session.send(
                TokensEvent.AttemptSucceeded({ config, access: kept }),
              ),
            );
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
        const end = (notice: "failed" | "codeExpired") =>
          apply(AccountEvent.AttemptEnded({ attempt: id, notice }));
        let waitMs = code.intervalSeconds * 1000;
        let nextMs = waitMs;
        for (;;) {
          const left = expiresAt - (yield* Clock.currentTimeMillis);
          yield* Effect.sleep(
            Duration.millis(Math.max(0, Math.min(nextMs, left))),
          );
          const now = yield* Clock.currentTimeMillis;
          if (now >= expiresAt) return yield* end("codeExpired");
          const answered = yield* client.deviceToken(code.deviceCode).pipe(
            Effect.tapError((failure) =>
              isLostPoll(failure)
                ? tokenFailureLog("code-token", failure)
                : Effect.void,
            ),
            Effect.retry({
              while: isLostPoll,
              schedule: lostAnswerBackoff(waitMs),
            }),
            Effect.result,
            Effect.timeoutOption(Duration.millis(expiresAt - now)),
          );
          if (Option.isNone(answered)) return yield* end("codeExpired");
          const answer = answered.value;
          if (Result.isSuccess(answer)) {
            const kept = yield* finishSignIn(id, config, answer.success);
            if (kept === "signed-in") yield* load;
            return;
          }
          const failure = answer.failure;
          const answeredAt = yield* Clock.currentTimeMillis;
          nextMs =
            failure.refusal === undefined
              ? waitMs
              : Math.max(waitMs, failure.refusal.retryAt - answeredAt);
          if (failure.deviceAnswer === "pending") continue;
          if (failure.deviceAnswer === "slow-down") {
            waitMs += SLOW_DOWN_MS;
            nextMs = waitMs;
            continue;
          }
          if (failure.deviceAnswer === "expired")
            return yield* end("codeExpired");
          if (failure.deviceAnswer === "denied") return yield* end("failed");
          yield* tokenFailureLog("code-token", failure);
          if (failure.refusal === undefined) return yield* end("failed");
        }
      }, withLogCategory("account"));

      const startCode = Semaphore.withPermit(tokenLock)(
        Effect.gen(function* () {
          const config = yield* options.config;
          const id = yield* newAttemptId;
          const current = yield* machine.state;
          if (
            current._tag === "SigningIn" &&
            current.attempt.via._tag === "Browser"
          ) {
            const switched = yield* apply(
              AccountEvent.SwitchedToCode({ attempt: id, config }),
            );
            if (Option.isNone(switched)) return Option.none();
            yield* withdraw(current.attempt.id);
            return Option.some({ id, config });
          }
          const started = yield* apply(
            AccountEvent.SignInStarted({ attempt: id, config, via: "code" }),
          );
          return Option.map(started, () => ({ id, config }));
        }),
      );

      const signInWithCode = Effect.gen(function* () {
        const start = yield* startCode;
        if (Option.isNone(start)) return;
        const { id, config } = start.value;
        yield* FiberHandle.clear(codeWait);
        const requested = yield* Effect.result(
          clientFor(config).requestDeviceCode,
        );
        if (Result.isFailure(requested)) {
          yield* tokenFailureLog("code", requested.failure);
          const { reason, refusal } = requested.failure;
          if (refusal === undefined) {
            yield* apply(
              AccountEvent.AttemptEnded({
                attempt: id,
                notice: reason === "transport" ? "codeAnswerLost" : "failed",
              }),
            );
            return;
          }
          const refused = yield* apply(
            AccountEvent.CodeRefused({
              attempt: id,
              kind: refusal.kind,
              retryAt: refusal.retryAt,
            }),
          );
          if (Option.isSome(refused))
            yield* FiberHandle.run(
              codeWait,
              waitUntil(
                refusal.retryAt,
                AccountEvent.StartTimePasses({
                  attempt: id,
                  retryAt: refusal.retryAt,
                }),
              ),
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
          }).pipe(
            Effect.ensuring(
              closePage({ flow: "code", state: id }, "ended-in-plugin"),
            ),
          ),
        );
      }).pipe(
        Effect.withSpan("Account.signInWithCode"),
        withLogCategory("account"),
      );

      const openCodePage = Effect.gen(function* () {
        const current = yield* machine.state;
        if (
          current._tag !== "SigningIn" ||
          current.attempt.via._tag !== "Shown"
        )
          return;
        const { id } = current.attempt;
        const { code } = current.attempt.via;
        const owner = { flow: "code", state: id } as const;
        yield* openPage(owner).pipe(
          Effect.andThen(browser.open(code.verificationUriComplete)),
          Effect.tapError(() => forgetPage(owner)),
        );
      }).pipe(Effect.withSpan("Account.openCodePage"));

      const openCloudPage = Effect.fn("Account.openCloudPage")(function* (
        cloudPage: CloudPage,
      ) {
        const current = yield* session.state;
        if (current._tag === "None") return;
        yield* browser.open(cloudPageUrl(current.config, cloudPage));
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
        const endedAttempts = yield* ended.state;
        const known = callbackState
          ? Option.getOrUndefined(endOf(endedAttempts, callbackState))
          : undefined;
        if (known === "cancelled") {
          if (Option.isSome(route)) yield* pending.end(route.value.state);
          yield* remember(callbackState ?? "", "withdrawn");
          return CallbackOutcome.Withdrawn();
        }
        if (Option.isNone(route)) return failed(known ?? "unknown-state");
        if (route.value.vaultId !== options.vaultId)
          return failed("other-vault");
        const resumed = yield* apply(
          AccountEvent.SignInStarted({
            attempt: route.value.state,
            config: yield* options.config,
            via: "browser",
          }),
        );
        if (Option.isSome(resumed))
          yield* openPage({ flow: "sign-in", state: route.value.state });
        const current = yield* machine.state;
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
          yield* closePage({ flow: "sign-in", state: id }, "returned-by-link");
          return yield* fail(id, "expired");
        }
        const consume = Effect.all(
          [
            pending.end(id),
            remember(id, "used"),
            closePage({ flow: "sign-in", state: id }, "returned-by-link"),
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
          ? closePage(
              { flow: "sign-out", state: signedOutState },
              "returned-by-link",
            )
          : Effect.void
        ).pipe(Effect.withSpan("Account.receiveSignedOut"));

      return Account.of({
        state,
        changes,
        signIn,
        continueSignIn,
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
