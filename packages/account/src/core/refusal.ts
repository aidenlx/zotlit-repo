import { Clock, Effect, Option, Schema } from "effect";
import type { HttpClientResponse } from "effect/http";

export const DEFAULT_WAIT_SECONDS = 60;

export const RefusalKind = Schema.Literals(["limit", "unavailable"]);
export type RefusalKind = typeof RefusalKind.Type;

export const Refusal = Schema.Struct({
  kind: RefusalKind,
  code: Schema.String,
  retryAt: Schema.Finite,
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

const waitSecondsOf = (value: string | undefined) => {
  const text = value?.trim();
  return text !== undefined && /^\d+$/u.test(text)
    ? Number(text)
    : DEFAULT_WAIT_SECONDS;
};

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
    return Option.some({
      kind,
      code,
      retryAt: now + waitSecondsOf(response.headers["retry-after"]) * 1000,
    });
  });
