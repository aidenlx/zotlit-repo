export interface SliceBounds {
  readonly requests: number;
  readonly rows: number;
  readonly wallMs: number;
}

export interface SlicePlan extends SliceBounds {
  readonly slicesWithoutProgress: number;
}

export interface SliceEnd {
  readonly started: number;
  readonly answered: number;
  readonly rows: number;
}

export interface SliceClock {
  readonly now: () => number;
  readonly after: (ms: number, run: () => void) => () => void;
}

const stopped = (reason: unknown) =>
  Error.isError(reason)
    ? reason
    : new Error("The request stopped before it started", { cause: reason });

export interface SliceSources extends SliceClock {
  readonly rows: () => number;
}

const REAL_SOURCES: SliceSources = {
  now: () => Temporal.Now.instant().epochMilliseconds,
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  rows: () => 0,
};

interface Slice {
  readonly deadline: number;
  readonly rowsAtOpen: number;
  readonly end: PromiseWithResolvers<SliceEnd>;
  readonly cancel: () => void;
  started: number;
  answered: number;
}

export function slicedFetch(
  inner: typeof fetch,
  { requests, rows, wallMs }: SliceBounds,
  sources: Partial<SliceSources> = {},
) {
  const { now, after, rows: rowsDone } = { ...REAL_SOURCES, ...sources };
  let slice: Slice | undefined;
  let free = false;
  let inFlight = 0;
  const waiting: {
    readonly go: (into: Slice | undefined) => void;
    readonly request: boolean;
  }[] = [];

  const spent = ({ started, rowsAtOpen }: Slice) =>
    started >= requests || rowsDone() - rowsAtOpen >= rows;

  const admit = () => {
    while (
      waiting.length > 0 &&
      (free || (slice !== undefined && !spent(slice) && now() < slice.deadline))
    ) {
      const next = waiting.shift()!;
      if (next.request) {
        inFlight++;
        if (slice !== undefined) slice.started++;
      }
      next.go(slice);
    }
  };

  const turn = (request: boolean, signal?: AbortSignal) => {
    const turned = Promise.withResolvers<Slice | undefined>();
    const entry = {
      request,
      go: (into: Slice | undefined) => {
        signal?.removeEventListener("abort", stop);
        turned.resolve(into);
      },
    };
    const stop = () => {
      const at = waiting.indexOf(entry);
      if (at !== -1) waiting.splice(at, 1);
      turned.reject(stopped(signal?.reason));
    };
    if (signal?.aborted) stop();
    else {
      signal?.addEventListener("abort", stop, { once: true });
      waiting.push(entry);
      admit();
      settle();
    }
    return turned.promise;
  };

  const settle = () => {
    if (slice === undefined || inFlight > 0) return;
    const timeOver = now() >= slice.deadline;
    if (!timeOver && (!spent(slice) || waiting.length === 0)) return;
    end(slice);
  };

  const end = (ended: Slice) => {
    slice = undefined;
    ended.cancel();
    ended.end.resolve({
      started: ended.started,
      answered: ended.answered,
      rows: rowsDone() - ended.rowsAtOpen,
    });
  };

  const gated: typeof fetch = async (input, init) => {
    const own = await turn(true, init?.signal ?? undefined);
    try {
      const response = await inner(input, init);
      if (own !== undefined && (response.ok || response.status === 304))
        own.answered++;
      return response;
    } finally {
      inFlight--;
      admit();
      settle();
    }
  };

  return {
    fetch: gated,
    open(): Promise<SliceEnd> {
      if (slice !== undefined) end(slice);
      const ends = Promise.withResolvers<SliceEnd>();
      slice = {
        deadline: now() + wallMs,
        rowsAtOpen: rowsDone(),
        end: ends,
        cancel: after(wallMs, settle),
        started: 0,
        answered: 0,
      };
      admit();
      return ends.promise;
    },
    pause: async (): Promise<void> => {
      await turn(false);
    },
    close(): void {
      free = true;
      if (slice !== undefined) end(slice);
      admit();
    },
  };
}

export type SlicedFetch = ReturnType<typeof slicedFetch>;
