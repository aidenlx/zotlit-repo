import {
  Clock,
  Context,
  Duration,
  Effect,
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
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { AccountApi, AccountApiError } from "./api.ts";
import { makeAccountApi } from "./api.ts";
import type { CloudConfig, CloudPage } from "./cloud.ts";
import { cloudPageUrl } from "./cloud.ts";
import type { AttemptEnd } from "./ended.ts";
import { EndedEvent, EndedMachine, endOf } from "./ended.ts";
import type { DeviceCode, TokenRequestFailed, Tokens } from "./oauth.ts";
import { oauthClient, tokenFailureLog } from "./oauth.ts";
import type { PageEnd } from "./ports.ts";
import { Browser, BrowserOpenFailed, PendingStore } from "./ports.ts";
import { makeRevocationQueue } from "./revocation-queue.ts";
import { makeSession } from "./session.ts";
import type { PageOwner } from "./sheet.ts";
import { SheetEvent, SheetMachine } from "./sheet.ts";
import type { AccountState, CallbackFailure, CallbackParams } from "./state.ts";
import {
  AccountEvent,
  AccountMachine,
  accountStateOf,
  CallbackOutcome,
  Warning,
} from "./state.ts";

const SIGN_IN_LIFETIME_MS = 10 * 60 * 1000;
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
      const browser = yield* Browser;
      const http = yield* HttpClient.HttpClient;
      const clientFor = yield* oauthClient;
      const random = yield* SecureRandom.SecureRandom;
      const codePoll = yield* FiberHandle.make<void, never>();
      const retryWait = yield* FiberHandle.make<void, never>();
      const codeWait = yield* FiberHandle.make<void, never>();
      const machine = yield* run(AccountMachine);
      const revocationQueue = yield* makeRevocationQueue({ clientFor });
      const sheet = yield* run(SheetMachine);
      const ended = yield* run(EndedMachine);
      const tokenLock = yield* Semaphore.make(1);
      const session = yield* makeSession({
        clientFor,
        lock: tokenLock,
        ended: (end) =>
          Effect.option(
            machine.send(
              end === "renewal-lost"
                ? AccountEvent.RenewalLost()
                : AccountEvent.SessionEndedByServer(),
            ),
          ).pipe(Effect.andThen(FiberHandle.clear(retryWait))),
      });

      const state = Effect.zipWith(
        machine.state,
        revocationQueue.state,
        (row, vault) => accountStateOf(row, vault),
      );
      const changes = Stream.zipLatestWith(
        machine.changes,
        revocationQueue.changes,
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

      const showPage = <E>(owner: PageOwner, open: Effect.Effect<void, E>) =>
        openPage(owner).pipe(
          Effect.andThen(open),
          Effect.tapError(() => forgetPage(owner)),
        );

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

      const requests = yield* makeAccountApi({
        http,
        clientVersion: options.clientVersion,
        access: session.access,
      });

      const api: AccountApi = { me: session.readMe(requests.me) };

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
      const restored = yield* session.restore(
        config,
        Effect.flatMap(newAttemptId, (sessionId) =>
          apply(AccountEvent.SessionRestored({ session: sessionId })),
        ),
      );
      if (restored === "usable") yield* Effect.forkScoped(load);
      yield* revocationQueue.restore(config);
      const startedAt = yield* Clock.currentTimeMillis;
      const endsAtStart = ({ expires }: { readonly expires: number }) =>
        restored !== "absent" || startedAt >= expires;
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
            const ended = yield* session.endInLock;
            if (Option.isNone(ended)) return Option.none();
            const { config, mark, record } = ended.value;
            const queued = yield* revocationQueue.queue(mark, record);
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
        yield* showPage(
          owner,
          browser.endSession(endSessionUrl(config, hint, owner.state)),
        ).pipe(Effect.ignore);
        if (queued) yield* revocationQueue.settle(config);
      }).pipe(Effect.withSpan("Account.signOut"), withLogCategory("account"));

      const openSignInPage = Effect.fnUntraced(function* (
        id: string,
        url: Option.Option<URL>,
      ) {
        const owner = { flow: "sign-in", state: id } as const;
        const opened = yield* Option.match(url, {
          onNone: () => Effect.fail(BrowserOpenFailed.make({})),
          onSome: (page) => showPage(owner, browser.open(page.href)),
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
            yield* session.beginInLock(config, tokens);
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
        yield* showPage(owner, browser.open(code.verificationUriComplete));
      }).pipe(Effect.withSpan("Account.openCodePage"));

      const openCloudPage = Effect.fn("Account.openCloudPage")(function* (
        cloudPage: CloudPage,
      ) {
        const cloud = yield* session.config;
        if (Option.isNone(cloud)) return;
        yield* browser.open(cloudPageUrl(cloud.value, cloudPage));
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
