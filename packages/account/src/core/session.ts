import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberHandle,
  Option,
  Result,
  Semaphore,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/plugin-kernel/worker/machine/machine.ts";

import type { AccountApiError } from "./api.ts";
import type { CloudConfig } from "./cloud.ts";
import type { OAuthClient, Tokens } from "./oauth.ts";
import { isSecureIssuer, tokenFailureLog } from "./oauth.ts";
import { Online, TokenStore } from "./ports.ts";
import type { StoredSession } from "./session-record.ts";
import { sessionText, storedSession } from "./session-record.ts";
import type { TokenFailure } from "./state.ts";
import {
  AccountRefreshUnsettled,
  AccountRefused,
  AccountSignedOut,
} from "./state.ts";
import type { Access, TokensState } from "./tokens.ts";
import {
  Mark,
  markOf,
  RESEND_WINDOW_MS,
  TokensEvent,
  TokensMachine,
} from "./tokens.ts";

const ACCESS_TOKEN_MARGIN_MS = 30 * 1000;

type SessionEnd = "renewal-lost" | "ended-by-server";

export class OutsideTokenLock extends Context.Service<OutsideTokenLock, true>()(
  "zotlit/account/OutsideTokenLock",
) {}

type HeldBody<A, E, R> = Effect.Effect<A, E, R> &
  ([OutsideTokenLock] extends [R]
    ? "this body takes tokenLock again: the lock has one permit and no re-entry, so the body waits for itself. Run session.access, api.me and the other users of the lock after the lock"
    : unknown);

export type TokenLock = <A, E, R>(
  body: HeldBody<A, E, R>,
) => Effect.Effect<A, E, R | OutsideTokenLock>;

export const outsideTokenLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, OutsideTokenLock, true);

interface SessionOptions {
  readonly clientFor: (config: CloudConfig) => OAuthClient;
  readonly ended: (end: SessionEnd) => Effect.Effect<unknown>;
}

const ofIssuer = (
  record: Option.Option<Option.Option<StoredSession>>,
  { issuer }: CloudConfig,
) =>
  Option.filter(Option.flatten(record), (stored) => stored.issuer === issuer);

export const makeSession = Effect.fnUntraced(function* ({
  clientFor,
  ended,
}: SessionOptions) {
  const tokenLock = yield* Semaphore.make(1);
  const lock: TokenLock = (body) => Semaphore.withPermit(tokenLock)(body);
  const tokenStore = yield* TokenStore;
  const online = yield* Online;
  const renewalWait = yield* FiberHandle.make<void, never>();
  const session = yield* run(TokensMachine);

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

  const dropTokens = (end: SessionEnd) =>
    Effect.gen(function* () {
      yield* tokenStore.clear;
      yield* ended(end);
      return yield* AccountSignedOut.make({});
    });

  const signedOutByServer = dropTokens("ended-by-server");

  const end = Effect.andThen(
    Effect.option(session.send(TokensEvent.SessionEndedByServer())),
    signedOutByServer,
  );

  const renewalLost = dropTokens("renewal-lost");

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

  const unsent = (
    reason: TokenFailure,
    check: "issuer" | "online" | "answer",
  ) =>
    Effect.logWarning("An account refresh was not sent").pipe(
      Effect.annotateLogs({ operation: "refresh", category: reason, check }),
      Effect.andThen(AccountRefreshUnsettled.make({ reason })),
    );

  const notSent = Effect.fnUntraced(function* (
    config: CloudConfig,
    mark: Mark,
  ) {
    if (!isSecureIssuer(config.issuer))
      return yield* unsent("insecure", "issuer");
    if (!(yield* online)) return yield* unsent("transport", "online");
    const resend = mark._tag === "Unsettled";
    if (!resend && !(yield* clientFor(config).reachable))
      return yield* unsent("transport", "answer");
  });

  const forcedRefresh = lock(
    Effect.gen(function* () {
      const current = yield* session.state;
      if (current._tag === "Valid")
        yield* notSent(current.config, markOf(current));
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

  const access = lock(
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
        yield* Effect.option(session.send(TokensEvent.AccessTokenAExpires()));
      }
      const before = yield* session.state;
      const mark = markOf(before);
      if (!(yield* windowOpen(mark))) return yield* AccountSignedOut.make({});
      yield* notSent(config, mark);
      const sent = yield* Effect.option(
        session.send(TokensEvent.RefreshSent()),
      );
      if (Option.isNone(sent) && (yield* session.state)._tag === "None")
        return yield* AccountSignedOut.make({});
      return yield* refreshHeld(config);
    }).pipe(Effect.uninterruptible),
  ).pipe(withLogCategory("account"));

  const readAnswered = Effect.option(session.send(TokensEvent.MeAnswered()));

  const readMe = <A, R>(request: Effect.Effect<A, AccountApiError, R>) => {
    const me: Effect.Effect<A, AccountApiError, R | OutsideTokenLock> =
      Effect.suspend(() =>
        request.pipe(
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
    return me;
  };

  const beginInLock = Effect.fnUntraced(function* (
    config: CloudConfig,
    tokens: Tokens,
  ) {
    const kept = yield* keep(config, tokens);
    yield* Effect.option(
      session.send(TokensEvent.AttemptSucceeded({ config, access: kept })),
    );
  });

  const endInLock = Effect.gen(function* () {
    const current = yield* session.state;
    if (current._tag === "None") return Option.none();
    const { config } = current;
    const mark = markOf(current);
    const record = yield* recordOf(config);
    yield* tokenStore.clear;
    yield* Effect.option(session.send(TokensEvent.SignOutRequested()));
    return Option.some({ config, mark, record });
  });

  const restore = Effect.fnUntraced(function* (
    config: CloudConfig,
    restored: Effect.Effect<unknown>,
  ) {
    const record = yield* held;
    const stored = ofIssuer(record, config);
    if (Option.isSome(stored)) {
      const mark = Option.match(stored.value.unsettled, {
        onNone: () => Mark.Settled(),
        onSome: ({ firstSentAt }) =>
          Mark.Unsettled({ firstSentAt, window: "inside" }),
      });
      yield* Effect.option(
        session.send(TokensEvent.SessionRestored({ config, mark })),
      );
      yield* restored;
      return (yield* holdMark(mark)) ? ("usable" as const) : ("lost" as const);
    }
    if (Option.isSome(record)) {
      yield* tokenStore.clear;
      yield* Effect.logWarning(
        "Removed a stored account session that this build cannot use",
      ).pipe(withLogCategory("account"));
    }
    return "absent" as const;
  });

  const config = Effect.map(session.state, (current) =>
    current._tag === "None" ? Option.none() : Option.some(current.config),
  );

  return {
    lock,
    access,
    readMe,
    config,
    beginInLock,
    endInLock,
    restore,
  };
});
