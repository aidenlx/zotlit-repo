import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MemoryGateTry } from "@zotlit/config/memory-gate";

import type { PaintHost } from "#desktop-paint";
import type { DesktopSlot, DesktopSlotOptions, SlotHost } from "#desktop-slot";
import { acquireDesktopSlot, ADMISSION_DEADLINE_MS } from "#desktop-slot";

export const MACHINE_START = Temporal.Instant.from(
  "2020-01-01T00:00:00Z",
).epochMilliseconds;

export function at(afterStartMs: number): string {
  return Temporal.Instant.fromEpochMilliseconds(
    MACHINE_START + afterStartMs,
  ).toString();
}

export const NO_PAINT: PaintHost = {
  platform: "no desktop",
  env: {},
  uid: 0,
  pid: 0,
  run: () => Promise.reject(new Error("this host has no paint probe")),
  spawn: () => {
    throw new Error("this host has no display assertion");
  },
};

/** A Memory Gate that answers each try with what answer() returns. It counts the tries and the leaves, and whether the run holds an admission that it took. */
export function fakeGate(
  answer: () => MemoryGateTry = () => ({ admitted: false }),
) {
  const state = { tries: 0, leaves: 0, holding: false };
  const memoryGate: SlotHost["memoryGate"] = () => ({
    try: () => {
      state.tries += 1;
      const tried = answer();
      if (tried.wait === undefined && tried.admitted) state.holding = true;
      return Promise.resolve(tried);
    },
    leave: () => {
      state.leaves += 1;
      state.holding = false;
    },
  });
  return { state, memoryGate };
}

export class FakeExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

interface Timer {
  at: number;
  order: number;
  pid: number;
  fire: () => void;
}

interface Entry {
  start: string;
  pgid: number;
  alive: boolean;
  stubborn: boolean;
  onExit: Set<() => void>;
  onSignal: Set<(signal: NodeJS.Signals) => void>;
}

export interface Latch<T> {
  wait: () => Promise<T>;
  open: (value: T) => void;
}

export interface FakeProcess {
  pid: number;
  start: string;
  host: SlotHost;
  logs: string[];
  run: <T>(work: (host: SlotHost) => Promise<T>) => Promise<T>;
  acquire: (options: DesktopSlotOptions) => Promise<DesktopSlot>;
  die: () => void;
}

export interface SlotMachine extends AsyncDisposable {
  dir: string;
  now: () => number;
  signals: { from: number; target: number; signal: NodeJS.Signals }[];
  exits: Map<number, number>;
  process: (spec?: {
    pid?: number;
    pgid?: number;
    env?: Record<string, string | undefined>;
    stubborn?: boolean;
    memoryGate?: SlotHost["memoryGate"];
  }) => FakeProcess;
  latch: <T>() => Latch<T>;
  advance: (ms: number) => Promise<void>;
  settled: () => Promise<void>;
  stamp: (path: string, ageMs: number) => Promise<void>;
}

export async function slotMachine(): Promise<SlotMachine> {
  const dir = await mkdtemp(join(tmpdir(), "desktop-slot-"));
  let now = MACHINE_START;
  let running = 0;
  let order = 0;
  let nextPid = 100;
  let timers: Timer[] = [];
  let idle: (() => void)[] = [];
  const table = new Map<number, Entry>();
  const signals: SlotMachine["signals"] = [];
  const exits = new Map<number, number>();

  const enter = () => {
    running += 1;
  };
  const leave = () => {
    running -= 1;
    if (running > 0) return;
    const waiting = idle;
    idle = [];
    for (const resolve of waiting) resolve();
  };
  const parked = () =>
    running === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => idle.push(resolve));
  const settled = async () => {
    do {
      await parked();
      await new Promise<void>((resolve) => setImmediate(resolve));
    } while (running > 0);
  };
  const park = <T>(arm: (wake: (value: T) => void) => void) =>
    new Promise<T>((resolve) => {
      if (running === 0) {
        throw new Error("a fake process waits outside run()");
      }
      arm((value) => {
        enter();
        resolve(value);
      });
      leave();
    });
  const die = (pid: number) => {
    const entry = table.get(pid);
    if (entry) entry.alive = false;
    timers = timers.filter((timer) => timer.pid !== pid);
  };
  const members = (target: number) =>
    [...table].filter(
      ([pid, entry]) =>
        entry.alive && (target > 0 ? pid === target : entry.pgid === -target),
    );

  return {
    dir,
    now: () => now,
    signals,
    exits,
    settled,
    latch: <T>(): Latch<T> => {
      let wake: ((value: T) => void) | undefined;
      return {
        wait: () =>
          park<T>((resume) => {
            wake = resume;
          }),
        open: (value) => {
          if (!wake) throw new Error("no fake process waits at this latch");
          wake(value);
        },
      };
    },
    advance: async (ms) => {
      const target = now + ms;
      for (;;) {
        await settled();
        const [next] = timers
          .filter((timer) => timer.at <= target)
          .toSorted((a, b) => a.at - b.at !== 0 ? a.at - b.at : a.order - b.order);
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        now = Math.max(now, next.at);
        next.fire();
      }
      now = target;
    },
    stamp: async (path, ageMs) => {
      const seconds = (now - ageMs) / 1000;
      await utimes(path, seconds, seconds);
    },
    process: (spec = {}) => {
      const pid = spec.pid ?? nextPid++;
      const entry: Entry = {
        start: `start ${order++} of pid ${pid}`,
        pgid: spec.pgid ?? pid,
        alive: true,
        stubborn: spec.stubborn ?? false,
        onExit: new Set(),
        onSignal: new Set(),
      };
      table.set(pid, entry);
      const logs: string[] = [];
      const host: SlotHost = {
        pid,
        env: { ...spec.env },
        now: () => now,
        sleep: (ms) =>
          park<void>((wake) => {
            timers.push({
              at: now + Math.max(0, ms),
              order: order++,
              pid,
              fire: () => wake(),
            });
          }),
        every: (ms, task) => {
          let stopped = false;
          const arm = (at: number) => {
            timers.push({
              at,
              order: order++,
              pid,
              fire: () => {
                if (stopped) return;
                arm(at + ms);
                enter();
                void task()
                  .catch((error: unknown) => {
                    if (!(error instanceof FakeExit)) throw error;
                  })
                  .finally(leave);
              },
            });
          };
          arm(now + ms);
          return () => {
            stopped = true;
          };
        },
        processInfo: (asked) => {
          const found = table.get(asked);
          return Promise.resolve(
            found?.alive ? { start: found.start, pgid: found.pgid } : {},
          );
        },
        alive: (target) => members(target).length > 0,
        signal: (target, signal) => {
          signals.push({ from: pid, target, signal });
          const victims = members(target);
          if (victims.length === 0) throw new Error("kill ESRCH");
          for (const [victim, found] of victims) {
            if (signal !== "SIGKILL") {
              if (found.stubborn) continue;
              for (const handler of found.onSignal) handler(signal);
            }
            die(victim);
          }
        },
        worktree: (cwd) => Promise.resolve(cwd ?? `/worktree/${pid}`),
        memoryGate: spec.memoryGate ?? fakeGate().memoryGate,
        onExit: (release) => {
          entry.onExit.add(release);
          return () => entry.onExit.delete(release);
        },
        onSignal: (handler) => {
          entry.onSignal.add(handler);
          return () => entry.onSignal.delete(handler);
        },
        exit: (code) => {
          exits.set(pid, code);
          for (const release of entry.onExit) release();
          die(pid);
          throw new FakeExit(code);
        },
      };
      const run: FakeProcess["run"] = (work) => {
        enter();
        return work(host).finally(leave);
      };
      return {
        pid,
        start: entry.start,
        host,
        logs,
        run,
        die: () => die(pid),
        acquire: (options) =>
          run(() =>
            acquireDesktopSlot({
              dir,
              command: `command ${pid}`,
              worktree: `/worktree/${pid}`,
              waitMs: ADMISSION_DEADLINE_MS,
              log: (message) => logs.push(message),
              paintHost: NO_PAINT,
              ...options,
              host,
            }),
          ),
      };
    },
    [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }),
  };
}
