import { Effect } from "effect";

import type { RangeBody } from "@zotlit/plugin-kernel/worker/byte-range.ts";
import { rangeRequest } from "@zotlit/plugin-kernel/worker/byte-range.ts";

const PROBE_BYTES = 2048;

const STALL_MS = 30_000;

function unlessStalled<T>(
  step: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return Effect.runPromise(
    Effect.promise(step).pipe(
      Effect.timeoutOrElse({
        duration: STALL_MS,
        orElse: () =>
          Effect.fail(
            Object.assign(
              new Error(
                `The local server sent no byte for ${STALL_MS / 1000} s`,
              ),
              { reason: "failed" },
            ),
          ),
      }),
    ),
  );
}

/**
 * The first `length` bytes of a response body, or null when the body ends
 * first. The local server of Capacitor on Android answers a range with 206 and
 * its `Content-Range`, but sends the file from the start of the range on to
 * its end, so the read stops at `length` and cancels the rest.
 */
async function bodyBytes(
  response: Response,
  { length, take }: RangeBody,
): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(length);
  let filled = 0;
  try {
    while (filled < length) {
      const { value, done } = await unlessStalled(() => reader.read());
      if (done) return null;
      const count = take(filled, value.length);
      if (count === null) return null;
      bytes.set(value.subarray(0, count), filled);
      filled += count;
    }
    return bytes;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function vaultRange(
  url: string,
  {
    start,
    end,
    size,
  }: {
    readonly start: number;
    readonly end: number;
    readonly size: number | null;
  },
  signal?: AbortSignal,
) {
  const request = rangeRequest("vault", { start, end }, size);
  const response = await unlessStalled((stalled) =>
    fetch(url, {
      headers: { Range: request.header },
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, stalled]) : stalled,
    }),
  );
  const { status, headers } = response;
  const answer = request.check({
    status,
    contentRange: headers.get("Content-Range"),
    contentLength: headers.get("Content-Length"),
  });
  if (typeof answer === "string") {
    await response.body?.cancel();
    return { status, bytes: null, total: null };
  }
  const bytes = await bodyBytes(response, answer);
  return { status, bytes, total: answer.total };
}

/**
 * On iOS, Obsidian ignores `Range` for a PDF and answers 200 with the whole file.
 */
export async function servesRanges(
  url: string,
  signal?: AbortSignal,
  reserve?: (length: number) => void,
): Promise<boolean> {
  reserve?.(PROBE_BYTES);
  const head = await vaultRange(
    url,
    {
      start: 0,
      end: PROBE_BYTES,
      size: null,
    },
    signal,
  );
  if (!head.bytes) return false;
  const half = PROBE_BYTES / 2;
  const prefix = head.bytes.subarray(0, half);
  const overlap = head.bytes.subarray(half);
  const replayWouldMatch = overlap.every(
    (byte, index) => byte === prefix[index],
  );
  if (replayWouldMatch) return false;
  reserve?.(half);
  const tail = await vaultRange(
    url,
    {
      start: half,
      end: PROBE_BYTES,
      size: head.total,
    },
    signal,
  );
  return (
    tail.bytes !== null &&
    tail.bytes.every((byte, index) => byte === overlap[index])
  );
}
