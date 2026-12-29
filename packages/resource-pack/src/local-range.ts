export type RangeFetch = (
  url: string,
  init: {
    readonly headers: { readonly Range: string };
    readonly cache?: RequestCache;
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

export interface RangeRequest {
  readonly offset: number;
  readonly length: number;
  readonly cache?: RequestCache;
}

export interface RangeAnswer {
  readonly status: number;
  readonly total: number | null;
  readonly readUpTo: (limit: number) => Promise<Uint8Array>;
}

export type ReadInTurn = <T>(
  request: RangeRequest,
  take: (answer: RangeAnswer) => Promise<T>,
) => Promise<T>;

export interface TurnOptions {
  readonly signal?: AbortSignal;
  readonly fetch?: RangeFetch;
}

const STALL_MS = 30_000;

// Capacitor on Android can answer one of two range requests at once with the
// Content-Range of the other: https://github.com/ionic-team/capacitor/pull/8357
const ANDROID_SERVER = /^https?:\/\/localhost\//;
const LOCK_OF_ALL_PLUGINS = "zotlit-local-server";

async function unlessStalled<T>(
  step: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stalled = new AbortController();
  const { promise: limit, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = Object.assign(
      new Error(`The local server sent no byte for ${STALL_MS / 1000} s`),
      { reason: "failed" },
    );
    reject(error);
    stalled.abort(error);
  }, STALL_MS);
  try {
    return await Promise.race([step(stalled.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function totalOf(
  response: Response,
  { offset, length }: RangeRequest,
): number | null {
  const [range, size] =
    response.headers.get("Content-Range")?.trim().split("/") ?? [];
  const total = Number(size);
  return response.status === 206 &&
    range === `bytes ${offset}-${offset + length - 1}` &&
    Number.isSafeInteger(total)
    ? total
    : null;
}

/** Gives `run` the only way to read ranges of `url`: await each read before the next one. */
export function localServerTurn<T>(
  url: string,
  run: (read: ReadInTurn) => Promise<T>,
  { signal, fetch = globalThis.fetch }: TurnOptions = {},
): Promise<T> {
  const read: ReadInTurn = async (request, take) => {
    const { offset, length, cache } = request;
    const response = await unlessStalled((stalled) =>
      fetch(url, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
        cache,
        signal: signal ? AbortSignal.any([signal, stalled]) : stalled,
      }),
    );
    const reader = response.body?.getReader();
    const readUpTo = async (limit: number): Promise<Uint8Array> => {
      const bytes = new Uint8Array(limit);
      let filled = 0;
      while (reader && filled < limit) {
        const { value, done } = await unlessStalled(() => reader.read());
        if (done) break;
        const taken = value.subarray(0, limit - filled);
        bytes.set(taken, filled);
        filled += taken.length;
      }
      return bytes.subarray(0, filled);
    };
    try {
      return await take({
        status: response.status,
        total: totalOf(response, request),
        readUpTo,
      });
    } finally {
      // The Android server sends the file on to its end, past the range asked for.
      await reader?.cancel().catch(() => undefined);
    }
  };
  return ANDROID_SERVER.test(url)
    ? navigator.locks.request(LOCK_OF_ALL_PLUGINS, { signal }, () => run(read))
    : run(read);
}
