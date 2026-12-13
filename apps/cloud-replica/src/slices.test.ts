import type { SliceClock } from "#slices.ts";
import { setImmediate } from "node:timers/promises";
import { expect, test } from "vitest";

import { slicedFetch } from "#slices.ts";

function simulatedClock() {
  let time = 0;
  const timers: { at: number; run: () => void }[] = [];
  const clock: SliceClock = {
    now: () => time,
    after: (ms, run) => {
      const timer = { at: time + ms, run };
      timers.push(timer);
      return () => {
        const at = timers.indexOf(timer);
        if (at !== -1) timers.splice(at, 1);
      };
    },
  };
  const settle = async () => {
    for (let turn = 0; turn < 20; turn++) await setImmediate();
  };
  return {
    clock,
    now: () => time,
    async runUntil(done: () => boolean) {
      await settle();
      while (!done()) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        if (next === undefined) throw new Error("nothing left to run");
        time = Math.max(time, next.at);
        next.run();
        await settle();
      }
    },
  };
}

const answer = (status: number) =>
  new Response(status === 304 ? null : "{}", { status });

function standIn(clock: SliceClock, takesMs: number, status = 200) {
  const starts: number[] = [];
  const inner: typeof fetch = () => {
    starts.push(clock.now());
    return new Promise((resolve) => {
      clock.after(takesMs, () => resolve(answer(status)));
    });
  };
  return { inner, starts };
}

async function syncOf(
  gated: typeof fetch,
  { requests, workers }: { requests: number; workers: number },
) {
  let left = requests;
  const outcomes: number[] = [];
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (left > 0) {
        left--;
        outcomes.push((await gated("https://api.test/items")).status);
      }
    }),
  );
  return outcomes;
}

test("a slice starts no request after its time, and ends no later than one request after it, against a slow stand-in", async () => {
  const sim = simulatedClock();
  const { inner, starts } = standIn(sim.clock, 70_000);
  const gate = slicedFetch(
    inner,
    { requests: 1000, rows: Infinity, wallMs: 300_000 },
    sim.clock,
  );
  let finished = false;
  const sync = syncOf(gate.fetch, { requests: 40, workers: 4 }).then(() => {
    finished = true;
  });
  const slices: { from: number; to: number }[] = [];
  while (!finished) {
    const from = sim.now();
    let ended = false;
    void gate.open().then(() => {
      ended = true;
    });
    await sim.runUntil(() => ended || finished);
    slices.push({ from, to: sim.now() });
  }
  await sync;

  expect(starts).toHaveLength(40);
  for (const { from, to } of slices) {
    expect(to - from).toBeLessThanOrEqual(300_000 + 70_000);
    const inSlice = starts.filter((at) => at >= from && at < to);
    expect(inSlice.every((at) => at < from + 300_000)).toBe(true);
  }
  expect(slices.length).toBeGreaterThan(1);
});

test("a slice starts at most its count of requests, and the next slice starts the rest", async () => {
  const sim = simulatedClock();
  const { inner, starts } = standIn(sim.clock, 1_000);
  const gate = slicedFetch(
    inner,
    { requests: 3, rows: Infinity, wallMs: 300_000 },
    sim.clock,
  );
  let finished = false;
  const sync = syncOf(gate.fetch, { requests: 10, workers: 4 }).then(() => {
    finished = true;
  });
  const perSlice: number[] = [];
  while (!finished) {
    const before = starts.length;
    let ended = false;
    void gate.open().then(() => {
      ended = true;
    });
    await sim.runUntil(() => ended || finished);
    perSlice.push(starts.length - before);
  }
  await sync;

  expect(perSlice).toEqual([3, 3, 3, 1]);
});

test.each([
  [200, 2],
  [304, 2],
  [503, 0],
  [429, 0],
])(
  "a slice counts a request answered with %i as answered: %i of 2",
  async (status, answered) => {
    const sim = simulatedClock();
    const { inner } = standIn(sim.clock, 1_000, status);
    const gate = slicedFetch(
      inner,
      { requests: 2, rows: Infinity, wallMs: 300_000 },
      sim.clock,
    );
    void syncOf(gate.fetch, { requests: 3, workers: 1 });
    let ended: unknown;
    void gate.open().then((end) => {
      ended = end;
    });
    await sim.runUntil(() => ended !== undefined);

    expect(ended).toEqual({ started: 2, answered, rows: 0 });
  },
);

test("a slice ends at its time with no request when the sync waits for no request", async () => {
  const sim = simulatedClock();
  const { inner, starts } = standIn(sim.clock, 1_000);
  const gate = slicedFetch(
    inner,
    { requests: 2, rows: Infinity, wallMs: 300_000 },
    sim.clock,
  );
  let ended: unknown;
  void gate.open().then((end) => {
    ended = end;
  });
  await sim.runUntil(() => ended !== undefined);

  expect({ ended, at: sim.now(), starts }).toEqual({
    ended: { started: 0, answered: 0, rows: 0 },
    at: 300_000,
    starts: [],
  });
});

test("a slice starts no request after the row store did its count of row reads and writes", async () => {
  const sim = simulatedClock();
  const rows = { done: 0 };
  const inner: typeof fetch = () =>
    new Promise((resolve) => {
      sim.clock.after(1_000, () => {
        rows.done += 30;
        resolve(answer(200));
      });
    });
  const gate = slicedFetch(
    inner,
    { requests: 1000, rows: 100, wallMs: 300_000 },
    { ...sim.clock, rows: () => rows.done },
  );
  void syncOf(gate.fetch, { requests: 20, workers: 1 });
  let ended: unknown;
  void gate.open().then((end) => {
    ended = end;
  });
  await sim.runUntil(() => ended !== undefined);

  expect({ ended, rows: rows.done }).toEqual({
    ended: { started: 4, answered: 4, rows: 120 },
    rows: 120,
  });
});

test("work with no request waits at a pause for the next slice once the row budget is spent, and runs on after a close", async () => {
  const sim = simulatedClock();
  const rows = { done: 0 };
  const gate = slicedFetch(
    () => Promise.resolve(answer(200)),
    { requests: 1000, rows: 100, wallMs: 300_000 },
    { ...sim.clock, rows: () => rows.done },
  );
  const steps: number[] = [];
  const apply = (async () => {
    for (let step = 1; step <= 6; step++) {
      await gate.pause();
      rows.done += 40;
      steps.push(step);
    }
  })();
  let first: unknown;
  void gate.open().then((end) => {
    first = end;
  });
  await sim.runUntil(() => first !== undefined);
  const inFirstSlice = [...steps];
  void gate.open();
  await sim.runUntil(
    () => steps.length >= 6 || steps.length > inFirstSlice.length + 2,
  );
  const inSecondSlice = steps.length - inFirstSlice.length;
  gate.close();
  await apply;

  expect({ first, inFirstSlice, inSecondSlice, steps }).toEqual({
    first: { started: 0, answered: 0, rows: 120 },
    inFirstSlice: [1, 2, 3],
    inSecondSlice: 3,
    steps: [1, 2, 3, 4, 5, 6],
  });
});

test("a slice that admits its last requests in the tick in which another request asks ends after their answers, and counts them", async () => {
  const sim = simulatedClock();
  const { inner, starts } = standIn(sim.clock, 1_000);
  const gate = slicedFetch(
    inner,
    { requests: 2, rows: Infinity, wallMs: 300_000 },
    sim.clock,
  );
  let answered = 0;
  for (const path of ["a", "b"])
    void gate.fetch(`https://api.test/${path}`).then(() => {
      answered++;
    });
  let ended: unknown;
  let endedAt: number | undefined;
  void gate.open().then((end) => {
    ended = end;
    endedAt = sim.now();
  });
  void gate.fetch("https://api.test/c");
  await sim.runUntil(() => ended !== undefined && answered === 2);

  expect({ ended, endedAt, starts }).toEqual({
    ended: { started: 2, answered: 2, rows: 0 },
    endedAt: 1_000,
    starts: [0, 0],
  });
});

test("a request that waits for a slice stops when its signal aborts", async () => {
  const sim = simulatedClock();
  const { inner, starts } = standIn(sim.clock, 1_000);
  const gate = slicedFetch(
    inner,
    { requests: 1, rows: Infinity, wallMs: 300_000 },
    sim.clock,
  );
  const stop = new AbortController();
  const waiting = gate.fetch("https://api.test/items", { signal: stop.signal });
  stop.abort(new Error("the sync stopped"));

  await expect(waiting).rejects.toThrow("the sync stopped");
  void gate.open();
  await sim.runUntil(() => true);
  expect(starts).toEqual([]);
});
