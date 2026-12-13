import { Effect } from "effect";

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

export function fetchRange(
  url: string,
  {
    offset,
    length,
    signal,
  }: {
    readonly offset: number;
    readonly length: number;
    readonly signal: AbortSignal;
  },
): Promise<Response> {
  return unlessStalled((stalled) =>
    fetch(url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      cache: "no-store",
      signal: AbortSignal.any([signal, stalled]),
    }),
  );
}

/**
 * The first `length` bytes of a response body, or null when the body ends
 * first. The local server of Capacitor on Android answers a range with 206 and
 * its `Content-Range`, but sends the file from the start of the range on to
 * its end, so the read stops at `length` and cancels the rest.
 */
export async function bodyBytes(
  response: Response,
  length: number,
): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(length);
  let filled = 0;
  try {
    while (filled < length) {
      const { value, done } = await unlessStalled(() => reader.read());
      if (done) return null;
      const take = Math.min(value.length, length - filled);
      bytes.set(value.subarray(0, take), filled);
      filled += take;
    }
    return bytes;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function range(
  url: string,
  start: number,
  end: number,
): Promise<Uint8Array | null> {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${end - 1}` },
    cache: "no-store",
  });
  if (response.status !== 206) {
    await response.body?.cancel();
    return null;
  }
  return bodyBytes(response, end - start);
}

/**
 * Whether the server of `url` gives one range of the file. It reads two
 * overlapping ranges, which must agree, so a server that answers 206 but sends
 * the file from its first byte gives none. A server that ignores `Range`
 * answers 200, as Obsidian on iOS does for a PDF; the check cancels that body,
 * so it reads no more of the file. The file must hold at least 2 KiB.
 */
export async function servesRanges(url: string): Promise<boolean> {
  const head = await range(url, 0, PROBE_BYTES);
  if (!head) return false;
  const half = PROBE_BYTES / 2;
  const tail = await range(url, half, PROBE_BYTES);
  return (
    tail !== null && tail.every((byte, index) => byte === head[half + index])
  );
}
