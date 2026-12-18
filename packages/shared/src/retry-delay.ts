import { Number as Num } from "effect";

export const MIN_RETRY_MS = 10_000;
export const retryDelayMs = Num.max(MIN_RETRY_MS);

type ResponseHeaders = Readonly<Record<string, string | undefined>>;

function delaySeconds(value: string | undefined) {
  if (value === undefined || !/^\d+$/.test(value.trim())) return undefined;
  const ms = Number(value) * 1000;
  return Number.isSafeInteger(ms) ? retryDelayMs(ms) / 1000 : undefined;
}

export const retryAfterSeconds = (headers: ResponseHeaders) =>
  delaySeconds(headers["retry-after"]);

export const backoffSeconds = (headers: ResponseHeaders) =>
  delaySeconds(headers["backoff"]);
