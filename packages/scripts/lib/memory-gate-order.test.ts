import { expect, it } from "vitest";

import type {
  AdmittedSlots,
  GateLoad,
  QueuedTicket,
} from "@zotlit/config/memory-gate";
import {
  BACKFILL_BOUND_MS,
  ownerVerdict,
  queueVerdict,
  slotsVerdict,
} from "@zotlit/config/memory-gate";

/**
 * A model of admission at the Memory Gate: the real queueVerdict, slotsVerdict and ownerVerdict, a fake clock, and no processes or files. At each admission it checks, for each queued ticket of this gate:
 *
 * The turn of an owner starts at the later of its last admission and the arrival of its first queued ticket. A run "takes the slots" of a ticket when the admitted slots, the run and the ticket do not fit in cpuSlots together, and the owner of the ticket is not held at ownerSlots.
 *
 * - P1, the bound: once a ticket has waited BACKFILL_BOUND_MS since the later of its arrival and the start of its owner's turn, no run of an owner whose turn started later takes its slots. A ticket of an older gate is exempt for each ticket that arrived after it, as that gate admits in arrival order.
 * - P2, the share: while a ticket is the first queued ticket of its owner, and it fits or has waited BACKFILL_BOUND_MS since it arrived, each other owner takes its slots at most once before its own owner has a run admitted.
 * - P0, progress: every ticket starts, and a ticket starts whenever no run is admitted.
 */

interface Job {
  readonly name: string;
  /** Undefined for a run of an older gate, which writes no owner. */
  readonly owner?: string;
  readonly width: number;
  readonly secs: number;
  readonly at: number;
}

interface Scenario {
  readonly cpuSlots: number;
  readonly ownerSlots: number | null;
  readonly jobs: readonly Job[];
}

interface Waiting extends QueuedTicket {
  readonly name: string;
  readonly width: number;
  readonly queuedAt: number;
  readonly secs: number;
}

interface Running extends AdmittedSlots {
  readonly ends: number;
}

const job = (
  name: string,
  owner: string | undefined,
  run: readonly number[],
) => ({
  name,
  ...(owner === undefined ? {} : { owner }),
  width: run[0]!,
  secs: run[1]!,
  at: run[2]!,
});

/** The model clock starts an hour after 0, so that no admission time is 0. */
const START = 3_600_000;
const modelSeconds = (ms: number) => (ms - START) / 1000;

const sum = (runs: readonly AdmittedSlots[]) =>
  runs.reduce((total, run) => total + run.width, 0);

/** The older gate of origin/next: it waits for each ticket that arrived before its own and fits or has waited the bound. */
function olderGateWaits(
  load: GateLoad,
  ticket: Waiting,
  { scenario, now }: { scenario: Scenario; now: number },
) {
  const inUse = sum(load.runs);
  for (const ahead of load.tickets) {
    if (ahead.seq >= ticket.seq) continue;
    if (ahead.width === undefined || ahead.queuedAt === undefined) return true;
    if (now - ahead.queuedAt >= BACKFILL_BOUND_MS) return true;
    if (slotsVerdict(inUse, ahead.width, scenario.cpuSlots) === undefined)
      return true;
  }
  return slotsVerdict(inUse, ticket.width, scenario.cpuSlots) !== undefined;
}

function admits(
  load: GateLoad,
  ticket: Waiting,
  { scenario, now }: { scenario: Scenario; now: number },
) {
  if (ticket.arrivalOnly === true)
    return !olderGateWaits(load, ticket, { scenario, now });
  const { cpuSlots, ownerSlots } = scenario;
  return (
    queueVerdict(load, ticket, { now, cpuSlots, ownerSlots }) === undefined &&
    slotsVerdict(sum(load.runs), ticket.width, cpuSlots) === undefined &&
    ownerVerdict(load, ticket, ownerSlots) === undefined
  );
}

function turns(load: GateLoad) {
  const first = new Map<string, number>();
  for (const ticket of load.tickets) {
    const at = ticket.queuedAt ?? 0;
    first.set(ticket.owner, Math.min(first.get(ticket.owner) ?? at, at));
  }
  return new Map(
    [...first].map(([owner, at]) => [
      owner,
      Math.max(at, load.served?.get(owner) ?? Number.NEGATIVE_INFINITY),
    ]),
  );
}

interface Admission {
  readonly load: GateLoad;
  readonly run: Waiting;
  readonly now: number;
  readonly scenario: Scenario;
  /** For each ticket, the owners that took its slots while it was first in its owner's queue. */
  readonly shares: Map<string, Map<string, number>>;
}

function check({ load, run, now, scenario, shares }: Admission): string[] {
  const problems: string[] = [];
  const inUse = sum(load.runs);
  const turn = turns(load);
  const s = (ms: number) => `${ms / 1000} s`;
  for (const ticket of load.tickets as readonly Waiting[]) {
    if (ticket === run || ticket.arrivalOnly === true) continue;
    if (inUse + run.width + ticket.width <= scenario.cpuSlots) continue;
    if (ownerVerdict(load, ticket, scenario.ownerSlots) !== undefined) continue;
    const own = turn.get(ticket.owner)!;
    const waited = now - Math.max(ticket.queuedAt, own);
    const exempt = run.arrivalOnly === true && run.seq < ticket.seq;
    if (waited >= BACKFILL_BOUND_MS && turn.get(run.owner)! > own && !exempt)
      problems.push(
        `P1: ${run.name} started at ${modelSeconds(now)} s in the slots of ${ticket.name}, which had waited ${s(waited)} since its turn`,
      );
    if (run.owner === ticket.owner) continue;
    if (load.tickets.find((each) => each.owner === ticket.owner) !== ticket)
      continue;
    const fits =
      slotsVerdict(inUse, ticket.width, scenario.cpuSlots) === undefined;
    if (!fits && now - ticket.queuedAt < BACKFILL_BOUND_MS) continue;
    const taken = shares.get(ticket.token) ?? new Map<string, number>();
    shares.set(ticket.token, taken);
    const times = (taken.get(run.owner) ?? 0) + 1;
    taken.set(run.owner, times);
    if (times > 1)
      problems.push(
        `P2: ${run.name} started at ${modelSeconds(now)} s in the slots of ${ticket.name}, run ${times} of its owner while ${ticket.name} waited`,
      );
  }
  return problems;
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let at = copy.length - 1; at > 0; at--) {
    const other = Math.floor(random() * (at + 1));
    [copy[at], copy[other]] = [copy[other]!, copy[at]!];
  }
  return copy;
}

interface Outcome {
  readonly starts: string[];
  readonly problems: string[];
}

function simulate(scenario: Scenario, random?: () => number): Outcome {
  const jobs = scenario.jobs.toSorted((a, b) => a.at - b.at);
  const horizon =
    START +
    Math.max(...jobs.map((each) => each.at)) * 1000 +
    jobs.reduce((total, each) => total + each.secs * 1000, 0) +
    (jobs.length + 2) * BACKFILL_BOUND_MS;
  const waiting: Waiting[] = [];
  let runs: Running[] = [];
  const served = new Map<string, number>();
  const shares = new Map<string, Map<string, number>>();
  const starts: string[] = [];
  const problems: string[] = [];
  let next = 0;
  let now = START;
  for (;;) {
    runs = runs.filter((run) => run.ends > now);
    for (; next < jobs.length && START + jobs[next]!.at * 1000 <= now; next++) {
      const { owner, ...rest } = jobs[next]!;
      const seq = next + 1;
      waiting.push({
        ...rest,
        token: rest.name,
        pid: 1000 + seq,
        seq,
        queuedAt: now,
        owner: owner ?? `pid:${1000 + seq}`,
        ...(owner === undefined ? { arrivalOnly: true } : {}),
      });
    }
    for (;;) {
      const load: GateLoad = { runs, tickets: waiting, served };
      const polled = random ? shuffled(waiting, random) : waiting;
      const run = polled.find((each) => admits(load, each, { scenario, now }));
      if (!run) break;
      problems.push(...check({ load, run, now, scenario, shares }));
      waiting.splice(waiting.indexOf(run), 1);
      runs = [
        ...runs,
        {
          pid: run.pid,
          width: run.width,
          owner: run.owner,
          ends: now + run.secs * 1000,
        },
      ];
      if (run.arrivalOnly !== true) served.set(run.owner, now);
      for (const each of waiting)
        if (each.owner === run.owner) shares.delete(each.token);
      starts.push(`${run.name}@${modelSeconds(now)}`);
      // Admissions take turns at the start lock, so no two share a millisecond.
      now += 1;
    }
    if (waiting.length > 0 && runs.length === 0) {
      problems.push(
        `P0: no run is admitted, and ${waiting.map((each) => each.name).join(", ")} wait at ${modelSeconds(now)} s`,
      );
      break;
    }
    const events = [
      ...(next < jobs.length ? [START + jobs[next]!.at * 1000] : []),
      ...runs.map((run) => run.ends),
      ...waiting
        .map((each) => each.queuedAt + BACKFILL_BOUND_MS)
        .filter((at) => at > now),
    ];
    if (events.length === 0) break;
    now = Math.max(now, Math.min(...events));
    if (now > horizon) {
      problems.push(
        `P0: ${waiting.map((each) => each.name).join(", ")} had not started at ${modelSeconds(now)} s`,
      );
      break;
    }
  }
  return { starts, problems };
}

const runsOf = (
  prefix: string,
  owner: (at: number) => string | undefined,
  { run, count = 5 }: { run: readonly number[]; count?: number },
) =>
  Array.from({ length: count }, (_, at) =>
    job(`${prefix}${at + 1}`, owner(at + 1), run),
  );

/** The scenarios of the verifier's scripts and the cases that the earlier rules failed, in seconds: [width, run time, arrival]. */
const SCENARIOS: Record<string, Scenario> = {
  batch: {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("a0", "a", [8, 4, 0]),
      ...runsOf("a", () => "a", { run: [8, 3, 0.1] }),
      job("b1", "b", [8, 3, 0.2]),
    ],
  },
  batchlate: {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("a0", "a", [8, 125, 0]),
      ...runsOf("a", () => "a", { run: [8, 3, 1] }),
      job("b1", "b", [8, 3, 122]),
    ],
  },
  starve2: {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("c0", "c", [2, 1, 0]),
      job("p-long", "pid:1", [8, 130, 1]),
      job("c-wide", "c", [12, 2, 2]),
      ...runsOf("p", (at) => `pid:${100 + at}`, { run: [8, 3, 123], count: 8 }),
    ],
  },
  "an owner served long ago that queues later": {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("d0", "d", [2, 1, 0]),
      job("c0", "c", [2, 1, 2]),
      job("long", "p", [8, 130, 4]),
      job("c-wide", "c", [12, 2, 5]),
      job("d1", "d", [8, 3, 123]),
      job("d2", "d", [8, 3, 123]),
    ],
  },
  "a wide ticket of an owner with a long run, while new owners keep arriving": {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("c0", "c", [4, 135, 0]),
      job("c-wide", "c", [12, 2, 0.5]),
      ...Array.from({ length: 14 }, (_, at) =>
        job(`n${at + 1}`, `n${at + 1}`, [4, 4, 121 + 1.5 * at]),
      ),
    ],
  },
  "an owner with a long run and one queued run, beside an owner that runs one at a time":
    {
      cpuSlots: 12,
      ownerSlots: null,
      jobs: [
        job("b-long", "b", [4, 300, 0]),
        ...runsOf("a", () => "a", { run: [8, 10, 1], count: 20 }),
        job("b1", "b", [8, 5, 2]),
      ],
    },
  "tickets of an older gate between ours, past the bound": {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("h", "a", [8, 128, 0]),
      job("N1-wide", "a", [12, 2, 0.1]),
      job("O2", undefined, [6, 2, 0.2]),
      job("N3", "b", [6, 2, 0.3]),
      job("O4", undefined, [8, 2, 0.4]),
      job("N5", "a", [6, 2, 0.5]),
      job("O6", undefined, [6, 2, 121]),
      job("N7", "d", [6, 2, 121]),
      job("N8", "b", [6, 2, 121]),
    ],
  },
  "a ticket of a busy owner before a later one of an older gate": {
    cpuSlots: 12,
    ownerSlots: null,
    jobs: [
      job("hold", "a", [4, 25, 0]),
      job("fill", "z", [8, 4, 0.1]),
      job("N-seq1", "a", [6, 2, 0.2]),
      job("O-seq2", undefined, [6, 2, 0.3]),
    ],
  },
  "an owner at ownerSlots": {
    cpuSlots: 16,
    ownerSlots: 4,
    jobs: [
      job("a0", "a", [4, 15, 0]),
      job("x0", "x", [4, 10, 0.1]),
      job("b-wide", "b", [12, 2, 0.2]),
      job("a1", "a", [2, 2, 0.3]),
    ],
  },
  "a wide ticket ahead of narrower ones of its owner": {
    cpuSlots: 16,
    ownerSlots: null,
    jobs: [
      job("a0", "a", [8, 12, 0]),
      job("a1-wide", "a", [11, 3, 0.1]),
      ...runsOf("a", () => "a", { run: [9, 2, 0.2], count: 4 }).map(
        (each, at) => ({
          ...each,
          name: `a${at + 2}`,
        }),
      ),
      job("b1", "b", [9, 3, 0.3]),
    ],
  },
};

it.each(Object.entries(SCENARIOS))(
  "keeps the bound, the share and progress: %s",
  (_, scenario) => {
    expect(simulate(scenario).problems).toEqual([]);
  },
);

it("starts b1 after one more run of a in batchlate, and c-wide before p1 in starve2", () => {
  expect(simulate(SCENARIOS["batchlate"]!).starts.slice(0, 4)).toEqual([
    "a0@0",
    "a1@125",
    "b1@128",
    "a2@131",
  ]);
  expect(simulate(SCENARIOS["starve2"]!).starts.slice(0, 4)).toEqual([
    "c0@0",
    "p-long@1",
    "c-wide@131",
    "p1@133",
  ]);
});

function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

function randomScenario(random: () => number): Scenario {
  const int = (low: number, high: number) =>
    low + Math.floor(random() * (high - low + 1));
  const cpuSlots = [8, 12, 16][int(0, 2)]!;
  const owners = ["a", "b", "c", "d"].slice(0, int(1, 4));
  const jobs = Array.from({ length: int(3, 12) }, (_, at) => {
    const kind = random();
    const owner =
      kind < 0.1
        ? undefined
        : kind < 0.25
          ? `pid:${2000 + at}`
          : owners[int(0, owners.length - 1)]!;
    const width = random() < 0.2 ? cpuSlots : int(1, Math.ceil(cpuSlots / 2));
    const secs = random() < 0.3 ? int(60, 200) : int(1, 10);
    const arrival = random() < 0.5 ? int(0, 5) : int(0, 300);
    return job(`j${at + 1}`, owner, [width, secs, arrival]);
  });
  return {
    cpuSlots,
    ownerSlots: random() < 0.3 ? int(2, cpuSlots) : null,
    jobs,
  };
}

it("keeps the bound, the share and progress in 3000 seeded random queues", () => {
  const failed: { seed: number; problems: string[]; scenario: Scenario }[] = [];
  for (let seed = 1; seed <= 3000; seed++) {
    const random = seeded(seed);
    const scenario = randomScenario(random);
    const { problems } = simulate(scenario, random);
    if (problems.length > 0)
      failed.push({ seed, problems: problems.slice(0, 2), scenario });
  }
  expect({ failed: failed.length, first: failed.slice(0, 2) }).toEqual({
    failed: 0,
    first: [],
  });
});
