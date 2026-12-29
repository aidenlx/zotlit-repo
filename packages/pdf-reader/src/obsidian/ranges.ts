import { Effect, Semaphore } from "effect";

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

interface RangeRequest {
  readonly offset: number;
  readonly length: number;
  readonly signal?: AbortSignal;
}

function fetchRange(
  url: string,
  { offset, length, signal }: RangeRequest,
): Promise<Response> {
  return unlessStalled((stalled) =>
    // oxlint-disable-next-line obsidianmd/no-restricted-globals -- requestUrl gives no stream and takes no signal
    fetch(url, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, stalled]) : stalled,
    }),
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
  length: number,
): Promise<Uint8Array | null> {
  const count = response.headers.get("Content-Length");
  if (count !== null && count !== String(length)) {
    await response.body?.cancel();
    return null;
  }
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

// On Android the local server can answer one of several reads at once with the
// headers of another (11 of 400 reads on a Pixel 7a, 4 at once).
const localServer = Semaphore.makeUnsafe(1);

async function inTurn<T>(
  read: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await Effect.runPromise(
      localServer.withPermits(1)(Effect.uninterruptible(Effect.promise(read))),
      { signal },
    );
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

export function readRange(
  url: string,
  { size, ...request }: RangeRequest & { readonly size?: number },
): Promise<{
  readonly status: number;
  readonly total: number;
  readonly bytes: Uint8Array | null;
}> {
  const { offset, length, signal } = request;
  return inTurn(async () => {
    const response = await fetchRange(url, request);
    const { status } = response;
    const header = response.headers.get("Content-Range")?.trim();
    const total = size ?? Number(header?.split("/").at(-1));
    if (
      status !== 206 ||
      !Number.isSafeInteger(total) ||
      total < offset + length ||
      header !== `bytes ${offset}-${offset + length - 1}/${total}`
    ) {
      await response.body?.cancel();
      return { status, total, bytes: null };
    }
    return { status, total, bytes: await bodyBytes(response, length) };
  }, signal);
}

/**
 * Whether the server of `url` gives one range of the file. It reads two
 * overlapping ranges, which must agree, so a server that answers 206 but sends
 * the file from its first byte gives none. A server that ignores `Range`
 * answers 200, as Obsidian on iOS does for a PDF; the check cancels that body,
 * so it reads no more of the file. The file must hold at least 2 KiB.
 */
export async function servesRanges(url: string): Promise<boolean> {
  const head = await readRange(url, { offset: 0, length: PROBE_BYTES });
  if (!head.bytes) return false;
  const { bytes, total } = head;
  const half = PROBE_BYTES / 2;
  const tail = await readRange(url, {
    offset: half,
    length: half,
    size: total,
  });
  return (
    tail.bytes?.every((byte, index) => byte === bytes[half + index]) ?? false
  );
}
