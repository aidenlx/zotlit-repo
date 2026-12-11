import type { Redacted } from "effect";
import {
  Clock,
  Data,
  Duration,
  Effect,
  FiberHandle,
  Option,
  Result,
  Schedule,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { Runner } from "@zotlit/plugin-kernel/worker/machine/machine.ts";
import { run } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { AccountPage, CloudConfig } from "./cloud.ts";
import { accountPage } from "./cloud.ts";
import type { AttemptEnd } from "./ended.ts";
import { EndedEvent, EndedMachine, endOf } from "./ended.ts";
import type {
  AuthorizationRefused,
  CallbackRejected,
  DeviceCode,
  OAuthClient,
  TokenRequestFailed,
  Tokens,
} from "./oauth.ts";
import { tokenFailureLog } from "./oauth.ts";
import type { PageEnd, PendingRoute } from "./ports.ts";
import { Browser, BrowserOpenFailed, PendingStore } from "./ports.ts";
import type { OutsideTokenLock, TokenLock } from "./session.ts";
import type { PageOwner } from "./sheet.ts";
import type {
  CallbackFailure,
  CallbackParams,
  RowState,
  SignInAttempt,
} from "./state.ts";
import { AccountEvent, CallbackOutcome } from "./state.ts";

const SIGN_IN_LIFETIME_MS = 10 * 60 * 1000;
const SLOW_DOWN_MS = 5 * 1000;
const MAX_BACKOFF_MS = 60 * 1000;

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

export interface PollWaits {
  readonly waitMs: number;
  readonly nextMs: number;
}

export type PollStep = Data.TaggedEnum<{
  Wait: { readonly waits: PollWaits };
  End: { readonly notice: "failed" | "codeExpired" };
  SignIn: { readonly tokens: Tokens };
}>;
export const PollStep = Data.taggedEnum<PollStep>();

export const pollStep = (
  { waitMs }: PollWaits,
  answer: Result.Result<Tokens, TokenRequestFailed>,
  answeredAt: number,
): PollStep => {
  if (Result.isSuccess(answer))
    return PollStep.SignIn({ tokens: answer.success });
  const { deviceAnswer, refusal } = answer.failure;
  const nextMs =
    refusal === undefined
      ? waitMs
      : Math.max(waitMs, refusal.retryAt - answeredAt);
  switch (deviceAnswer) {
    case "pending":
      return PollStep.Wait({ waits: { waitMs, nextMs } });
    case "slow-down":
      return PollStep.Wait({
        waits: { waitMs: waitMs + SLOW_DOWN_MS, nextMs: waitMs + SLOW_DOWN_MS },
      });
    case "expired":
      return PollStep.End({ notice: "codeExpired" });
    case "denied":
      return PollStep.End({ notice: "failed" });
    case undefined:
      return refusal === undefined
        ? PollStep.End({ notice: "failed" })
        : PollStep.Wait({ waits: { waitMs, nextMs } });
  }
};

export type CallbackDecision = Data.TaggedEnum<{
  Withdrawn: object;
  Failed: { readonly reason: CallbackFailure };
  Resume: { readonly route: PendingRoute };
}>;
export const CallbackDecision = Data.taggedEnum<CallbackDecision>();

export const callbackDecision = ({
  known,
  route,
  vaultId,
}: {
  readonly known: AttemptEnd | undefined;
  readonly route: Option.Option<PendingRoute>;
  readonly vaultId: string;
}): CallbackDecision => {
  if (known === "cancelled") return CallbackDecision.Withdrawn();
  if (Option.isNone(route))
    return CallbackDecision.Failed({ reason: known ?? "unknown-state" });
  if (route.value.vaultId !== vaultId)
    return CallbackDecision.Failed({ reason: "other-vault" });
  return CallbackDecision.Resume({ route: route.value });
};

export type ArrivalDecision = Data.TaggedEnum<{
  NotWaiting: object;
  Expired: { readonly attempt: SignInAttempt };
  Exchange: { readonly attempt: SignInAttempt };
}>;
export const ArrivalDecision = Data.taggedEnum<ArrivalDecision>();

export const arrivalDecision = (
  current: RowState,
  route: PendingRoute,
  now: number,
): ArrivalDecision => {
  if (current._tag !== "SigningIn" || current.attempt.id !== route.state)
    return ArrivalDecision.NotWaiting();
  return now >= route.expires
    ? ArrivalDecision.Expired({ attempt: current.attempt })
    : ArrivalDecision.Exchange({ attempt: current.attempt });
};

export type CheckDecision = Data.TaggedEnum<{
  Issuer: object;
  Refused: object;
  Exchange: { readonly code: Redacted.Redacted<string> };
}>;
export const CheckDecision = Data.taggedEnum<CheckDecision>();

export const checkDecision = (
  checked: Result.Result<
    Redacted.Redacted<string>,
    CallbackRejected | AuthorizationRefused
  >,
): CheckDecision => {
  if (Result.isSuccess(checked))
    return CheckDecision.Exchange({ code: checked.success });
  const failure = checked.failure;
  return failure._tag === "CallbackRejected" &&
    (failure.reason === "missingIssuer" || failure.reason === "issuerMismatch")
    ? CheckDecision.Issuer()
    : CheckDecision.Refused();
};

interface SignInAttemptOptions {
  readonly vaultId: string;
  readonly cloud: Effect.Effect<CloudConfig>;
  readonly clientFor: (config: CloudConfig) => OAuthClient;
  readonly lock: TokenLock;
  readonly row: Runner<RowState, AccountEvent>;
  readonly begin: (config: CloudConfig, tokens: Tokens) => Effect.Effect<void>;
  readonly signedIn: Effect.Effect<void, never, OutsideTokenLock>;
  readonly newAttemptId: Effect.Effect<string>;
  readonly waitUntil: (
    retryAt: number,
    ended: AccountEvent,
  ) => Effect.Effect<void>;
  readonly pages: {
    readonly open: (owner: PageOwner) => Effect.Effect<unknown>;
    readonly show: <E>(
      owner: PageOwner,
      open: Effect.Effect<void, E>,
    ) => Effect.Effect<void, E>;
    readonly close: (owner: PageOwner, end: PageEnd) => Effect.Effect<void>;
  };
}

export const makeSignInAttempt = Effect.fnUntraced(function* ({
  vaultId,
  cloud,
  clientFor,
  lock,
  row,
  begin,
  signedIn,
  newAttemptId,
  waitUntil,
  pages,
}: SignInAttemptOptions) {
  const pending = yield* PendingStore;
  const browser = yield* Browser;
  const codePoll = yield* FiberHandle.make<void, never>();
  const codeWait = yield* FiberHandle.make<void, never>();
  const ended = yield* run(EndedMachine);

  const apply = (event: AccountEvent) => Effect.option(row.send(event));

  const remember = (
    attempt: string,
    end: Exclude<AttemptEnd, "cancelled"> | "withdrawn",
  ) => Effect.option(ended.send(EndedEvent.ACallback({ attempt, end })));

  const endRoutes = (ends: (route: { readonly expires: number }) => boolean) =>
    Effect.gen(function* () {
      const routes = yield* pending.routes;
      yield* Effect.forEach(
        routes.filter((route) => route.vaultId === vaultId && ends(route)),
        (route) => pending.end(route.state),
        { discard: true, concurrency: 1 },
      );
    });

  const openSignInPage = Effect.fnUntraced(function* (
    id: string,
    url: Option.Option<AccountPage>,
  ) {
    const owner = { flow: "sign-in", state: id } as const;
    const opened = yield* Option.match(url, {
      onNone: () => Effect.fail(BrowserOpenFailed.make({})),
      onSome: (page) => pages.show(owner, browser.open(page)),
    }).pipe(Effect.result);
    if (Result.isSuccess(opened)) return;
    yield* pending.end(id);
    yield* apply(AccountEvent.AttemptEnded({ attempt: id, notice: "failed" }));
    yield* Effect.logWarning("Could not open the sign-in page");
  });

  const startAttempt = (
    started: Data.TaggedEnum.Args<AccountEvent, "SignInStarted">,
  ) =>
    Effect.tap(apply(AccountEvent.SignInStarted(started)), (applied) =>
      Option.isSome(applied) ? endRoutes(() => true) : Effect.void,
    );

  const signIn = Effect.gen(function* () {
    const config = yield* cloud;
    const authorized = yield* Effect.result(clientFor(config).authorize);
    if (Result.isFailure(authorized)) {
      const id = yield* newAttemptId;
      const started = yield* startAttempt({
        attempt: id,
        config,
        via: "browser",
      });
      if (Option.isNone(started)) return;
      yield* apply(
        AccountEvent.AttemptEnded({ attempt: id, notice: "failed" }),
      );
      yield* Effect.logWarning("The sign-in issuer is not an HTTPS address");
      return;
    }
    const { url, transaction } = authorized.success;
    const id = transaction.state;
    const started = yield* startAttempt({
      attempt: id,
      config,
      via: "browser",
    });
    if (Option.isNone(started)) return;
    const now = yield* Clock.currentTimeMillis;
    yield* pending.begin(
      {
        state: id,
        vaultId,
        expires: now + SIGN_IN_LIFETIME_MS,
      },
      transaction,
    );
    yield* openSignInPage(id, accountPage(config, url.href));
  }).pipe(Effect.withSpan("Account.signIn"), withLogCategory("account"));

  const continueSignIn = Effect.gen(function* () {
    const current = yield* row.state;
    if (current._tag !== "SigningIn" || current.attempt.via._tag !== "Browser")
      return;
    const { id, config } = current.attempt;
    const transaction = yield* pending.transaction(id);
    const url = yield* Effect.transposeOption(
      Option.map(transaction, (held) => clientFor(config).authorizeUrl(held)),
    );
    yield* openSignInPage(
      id,
      Option.flatMap(url, (held) => accountPage(config, held.href)),
    );
  }).pipe(
    Effect.withSpan("Account.continueSignIn"),
    withLogCategory("account"),
  );

  const withdraw = (id: string) =>
    Effect.all(
      [
        pending.withdraw(id),
        Effect.option(ended.send(EndedEvent.YouCancel({ attempt: id }))),
        pages.close({ flow: "sign-in", state: id }, "ended-in-plugin"),
      ],
      { concurrency: 1, discard: true },
    );

  const cancel = lock(
    Effect.gen(function* () {
      const current = yield* row.state;
      if (current._tag !== "SigningIn") return;
      const { id, via } = current.attempt;
      const cancelled = yield* apply(
        AccountEvent.AttemptEnded({ attempt: id, notice: "cancelled" }),
      );
      if (Option.isNone(cancelled)) return;
      if (via._tag === "Browser") yield* withdraw(id);
      yield* FiberHandle.clear(codePoll);
      yield* FiberHandle.clear(codeWait);
    }),
  ).pipe(Effect.withSpan("Account.cancelSignIn"));

  const finishSignIn = (id: string, config: CloudConfig, tokens: Tokens) =>
    lock(
      Effect.gen(function* () {
        const waiting = yield* row.state;
        if (waiting._tag !== "SigningIn" || waiting.attempt.id !== id)
          return "cancelled" as const;
        yield* begin(config, tokens);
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
    const intervalMs = code.intervalSeconds * 1000;
    let waits: PollWaits = { waitMs: intervalMs, nextMs: intervalMs };
    for (;;) {
      const left = expiresAt - (yield* Clock.currentTimeMillis);
      yield* Effect.sleep(
        Duration.millis(Math.max(0, Math.min(waits.nextMs, left))),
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
          schedule: lostAnswerBackoff(waits.waitMs),
        }),
        Effect.result,
        Effect.timeoutOption(Duration.millis(expiresAt - now)),
      );
      if (Option.isNone(answered)) return yield* end("codeExpired");
      const answer = answered.value;
      const answeredAt = yield* Clock.currentTimeMillis;
      const step = pollStep(waits, answer, answeredAt);
      if (step._tag === "SignIn") {
        const kept = yield* finishSignIn(id, config, step.tokens);
        if (kept === "signed-in") yield* signedIn;
        return;
      }
      if (Result.isFailure(answer) && answer.failure.deviceAnswer === undefined)
        yield* tokenFailureLog("code-token", answer.failure);
      if (step._tag === "End") return yield* end(step.notice);
      waits = step.waits;
    }
  }, withLogCategory("account"));

  const startCode = lock(
    Effect.gen(function* () {
      const config = yield* cloud;
      const id = yield* newAttemptId;
      const current = yield* row.state;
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
      const started = yield* startAttempt({
        attempt: id,
        config,
        via: "code",
      });
      return Option.map(started, () => ({ id, config }));
    }),
  );

  const signInWithCode = Effect.gen(function* () {
    const start = yield* startCode;
    if (Option.isNone(start)) return;
    const { id, config } = start.value;
    yield* FiberHandle.clear(codeWait);
    const requested = yield* Effect.result(clientFor(config).requestDeviceCode);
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
          pages.close({ flow: "code", state: id }, "ended-in-plugin"),
        ),
      ),
    );
  }).pipe(
    Effect.withSpan("Account.signInWithCode"),
    withLogCategory("account"),
  );

  const openCodePage = Effect.gen(function* () {
    const current = yield* row.state;
    if (current._tag !== "SigningIn" || current.attempt.via._tag !== "Shown")
      return;
    const { id } = current.attempt;
    const { code } = current.attempt.via;
    const owner = { flow: "code", state: id } as const;
    yield* pages.show(owner, browser.open(code.verificationUriComplete));
  }).pipe(Effect.withSpan("Account.openCodePage"));

  const failed = (reason: CallbackFailure) =>
    CallbackOutcome.Failed({ reason });

  const fail = Effect.fnUntraced(function* (
    attempt: string,
    reason: CallbackFailure,
  ) {
    const live = yield* apply(
      AccountEvent.AttemptEnded({ attempt, notice: "failed" }),
    );
    return Option.isSome(live) ? failed(reason) : CallbackOutcome.Withdrawn();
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
    const decision = callbackDecision({ known, route, vaultId });
    if (decision._tag === "Withdrawn") {
      if (Option.isSome(route)) yield* pending.end(route.value.state);
      yield* remember(callbackState ?? "", "withdrawn");
      return CallbackOutcome.Withdrawn();
    }
    if (decision._tag === "Failed") return failed(decision.reason);
    const resumed = yield* apply(
      AccountEvent.SignInStarted({
        attempt: decision.route.state,
        config: yield* cloud,
        via: "browser",
      }),
    );
    if (Option.isSome(resumed))
      yield* pages.open({ flow: "sign-in", state: decision.route.state });
    const current = yield* row.state;
    const now = yield* Clock.currentTimeMillis;
    const arrival = arrivalDecision(current, decision.route, now);
    if (arrival._tag === "NotWaiting") return failed("unknown-state");
    const { id, config } = arrival.attempt;
    const client = clientFor(config);
    if (arrival._tag === "Expired") {
      yield* pending.end(id);
      yield* remember(id, "expired");
      yield* pages.close({ flow: "sign-in", state: id }, "returned-by-link");
      return yield* fail(id, "expired");
    }
    const consume = Effect.all(
      [
        pending.end(id),
        remember(id, "used"),
        pages.close({ flow: "sign-in", state: id }, "returned-by-link"),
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
    const grant = checkDecision(checked);
    if (grant._tag === "Issuer") return failed("issuer");
    yield* consume;
    if (grant._tag === "Refused") return yield* fail(id, "refused");
    const tokens = yield* Effect.result(
      client.exchangeCode({
        code: grant.code,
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
    yield* signedIn;
    return CallbackOutcome.SignedIn();
  }, withLogCategory("account"));

  const restore = Effect.fnUntraced(function* (sessionFound: boolean) {
    const startedAt = yield* Clock.currentTimeMillis;
    const endsAtStart = ({ expires }: { readonly expires: number }) =>
      sessionFound || startedAt >= expires;
    yield* endRoutes(endsAtStart);
    const withdrawnRoutes = (yield* pending.routes).filter(
      (route) => route.vaultId === vaultId && route.withdrawn,
    );
    if (withdrawnRoutes.length > 0)
      yield* Effect.option(
        ended.send(
          EndedEvent.ObsidianRestarts({
            withdrawn: withdrawnRoutes.map((route) => route.state),
          }),
        ),
      );
  });

  return {
    signIn,
    continueSignIn,
    signInWithCode,
    cancel,
    openCodePage,
    receiveCallback,
    restore,
  };
});
