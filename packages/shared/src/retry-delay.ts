import { Effect, Schema } from "effect";

export const MIN_RETRY_MS = 10_000;

export const RetryDelay = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(MIN_RETRY_MS),
).pipe(Schema.brand("RetryDelay"));
export type RetryDelay = typeof RetryDelay.Type;

export const retryDelayMs = (ms: number): RetryDelay =>
  RetryDelay.make(Math.max(MIN_RETRY_MS, ms));

export const sleepForRetry = (delay: RetryDelay) => Effect.sleep(delay);

export const retryAt = (now: number, delay: RetryDelay) => now + delay;

type ResponseHeaders = Readonly<Record<string, string | undefined>>;

function delayFromSeconds(value: string | undefined) {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  const ms = Number(value) * 1000;
  return Number.isSafeInteger(ms) ? retryDelayMs(ms) : undefined;
}

export const retryAfterMs = (headers: ResponseHeaders) =>
  delayFromSeconds(headers["retry-after"]);

export interface RetryResponse {
  readonly status: number;
  readonly retryAfterMs: RetryDelay | undefined;
  readonly backoffMs: RetryDelay | undefined;
}

export const decodeRetryResponse = (response: {
  readonly status: number;
  readonly headers: ResponseHeaders;
}): RetryResponse => ({
  status: response.status,
  retryAfterMs: retryAfterMs(response.headers),
  backoffMs: delayFromSeconds(response.headers["backoff"]),
});
