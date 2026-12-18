import { Clock, Duration, Effect, Option, Result, Schema } from "effect";
import type { HttpClientResponse } from "effect/http";
import { Headers } from "effect/http";

import type { RetryDelay } from "@zotlit/shared/retry-delay";
import { retryAt, retryDelayMs } from "@zotlit/shared/retry-delay";

export const DEFAULT_WAIT_SECONDS = 60;

const MINUTE_MS = Duration.toMillis(Duration.minutes(1));

export const shownRetryTime = (retryAt: number): number =>
  Math.ceil(retryAt / MINUTE_MS) * MINUTE_MS;

export const RefusalKind = Schema.Literals(["limit", "unavailable"]);
export type RefusalKind = typeof RefusalKind.Type;

export const Refusal = Schema.Struct({
  kind: RefusalKind,
  code: Schema.String,
  retryAt: Schema.Finite,
  requestId: Schema.optionalKey(Schema.String),
});
export type Refusal = typeof Refusal.Type;

const KINDS = new Map<number, RefusalKind>([
  [429, "limit"],
  [503, "unavailable"],
]);

const DEFAULT_CODES: Record<RefusalKind, string> = {
  limit: "TOO_MANY_REQUESTS",
  unavailable: "TEMPORARILY_UNAVAILABLE",
};

const Body = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  _tag: Schema.optionalKey(Schema.String),
});
const decodeBody = Schema.decodeUnknownOption(Body);

const waitMs = (headers: Headers.Headers, now: number): RetryDelay =>
  Option.fromUndefinedOr(headers["retry-after"]).pipe(
    Option.flatMap((text) => Result.getSuccess(Headers.parseRetryAfter(text))),
    Option.map((retryAfter) =>
      Duration.toMillis(Headers.retryAfterDelay(retryAfter, now)),
    ),
    Option.filter((ms) => Number.isSafeInteger(ms)),
    Option.getOrElse(() => DEFAULT_WAIT_SECONDS * 1000),
    retryDelayMs,
  );

export const refusalOf = (
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<Option.Option<Refusal>> =>
  Effect.gen(function* () {
    const kind = KINDS.get(response.status);
    if (kind === undefined) return Option.none();
    const body = yield* Effect.option(response.json);
    const code = Option.flatMap(body, (value) => decodeBody(value)).pipe(
      Option.flatMap(({ code, error, _tag }) =>
        Option.fromUndefinedOr(code ?? error ?? _tag),
      ),
      Option.getOrElse(() => DEFAULT_CODES[kind]),
    );
    const now = yield* Clock.currentTimeMillis;
    const requestId = response.headers["request-id"];
    return Option.some({
      kind,
      code,
      retryAt: retryAt(now, waitMs(response.headers, now)),
      ...(requestId === undefined ? {} : { requestId }),
    });
  });
