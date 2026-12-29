import { Clock, Context, Effect, Option, Result, Semaphore } from "effect";

import type { SignInEnd } from "@zotlit/cloud-contract";
import type { CloudConfig } from "@zotlit/device-grant/cloud.ts";
import type {
  TokenFailure,
  TokenRequestFailed,
} from "@zotlit/device-grant/oauth-requests.ts";
import {
  isSecureIssuer,
  tokenFailureLog,
} from "@zotlit/device-grant/oauth-requests.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/shared/machine";

import type { AccountApiError } from "./api.ts";
import type { OAuthClient, Tokens } from "./oauth.ts";
import { Online, TokenStore } from "./ports.ts";
import type { SessionEnd, StoredSession } from "./session-record.ts";
import {
  endText,
  sessionText,
  storedEnd,
  storedSession,
} from "./session-record.ts";
import {
  AccountRefreshUnsettled,
  AccountRefused,
  AccountSignedOut,
} from "./state.ts";
import type { Access } from "./tokens.ts";
import { Mark, markOf, TokensEvent, TokensMachine } from "./tokens.ts";

const ACCESS_TOKEN_MARGIN_MS = 30 * 1000;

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

const sessionEnds: Record<SignInEnd, SessionEnd> = {
  reuse: "endedByReuse",
  "signed-out": "endedBySignOut",
  password: "endedByPassword",
};

const sessionEndOf = ({ signInEnd }: TokenRequestFailed): SessionEnd =>
  signInEnd === undefined ? "endedByServer" : sessionEnds[signInEnd];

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

  const signedOutByServer = Effect.fnUntraced(function* (how: SessionEnd) {
    const record = yield* endText(how);
    yield* tokenStore.write(record);
    yield* ended(how);
    return yield* AccountSignedOut.make({});
  });

  const end = (how: SessionEnd) =>
    Effect.andThen(
      Effect.option(session.send(TokensEvent.SessionEndedByServer())),
      signedOutByServer(how),
    );

  const unsettle = Effect.fnUntraced(function* (
    config: CloudConfig,
    stored: StoredSession,
    lostSend: { readonly sentAt: number; readonly reason: TokenFailure },
  ) {
    const { sentAt, reason } = lostSend;
    const next = yield* Effect.option(
      session.send(TokensEvent.NoAnswer({ sentAt })),
    );
    const mark = Option.map(next, (state) => markOf(state));
    if (Option.isSome(mark) && mark.value._tag === "Unsettled") {
      const { firstSentAt } = mark.value;
      const record = yield* sessionText({
        ...stored,
        issuer: config.issuer,
        unsettled: Option.some({ firstSentAt }),
      });
      yield* tokenStore.write(record);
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
      if (failure.invalidGrant) return yield* end(sessionEndOf(failure));
      if (failure.refusal !== undefined) {
        yield* Effect.option(session.send(TokensEvent.RefreshRefused()));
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
    return { token: kept.token, apiOrigin: config.apiOrigin };
  });

  const refreshHeld = Effect.fnUntraced(function* (config: CloudConfig) {
    const record = yield* Effect.map(held, (text) => Option.flatten(text));
    if (Option.isNone(record)) return yield* end("endedByServer");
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

  const notSent = Effect.fnUntraced(function* (config: CloudConfig) {
    if (!isSecureIssuer(config.issuer))
      return yield* unsent("insecure", "issuer");
    if (!(yield* online)) return yield* unsent("transport", "online");
    if (!(yield* clientFor(config).reachable))
      return yield* unsent("transport", "answer");
  });

  const forcedRefresh = lock(
    Effect.gen(function* () {
      const current = yield* session.state;
      if (current._tag === "Valid") yield* notSent(current.config);
      const next = yield* Effect.option(
        session.send(TokensEvent.MeUnauthorized()),
      );
      if (Option.isNone(next)) return false;
      if (next.value._tag === "None")
        return yield* signedOutByServer("endedByServer");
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
      yield* notSent(config);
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
    endRestored: (end: SessionEnd) => Effect.Effect<unknown>,
  ) {
    const text = yield* tokenStore.read;
    const kept = Option.flatMap(text, (value) => storedEnd(value));
    if (Option.isSome(kept)) {
      yield* endRestored(kept.value);
      return "absent" as const;
    }
    const record = Option.map(text, (value) => storedSession(value));
    const stored = ofIssuer(record, config);
    if (Option.isSome(stored)) {
      const mark = Option.match(stored.value.unsettled, {
        onNone: () => Mark.Settled(),
        onSome: ({ firstSentAt }) => Mark.Unsettled({ firstSentAt }),
      });
      yield* Effect.option(
        session.send(TokensEvent.SessionRestored({ config, mark })),
      );
      yield* restored;
      return "usable" as const;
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
