import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  DESKTOP_DIR_ENV,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
} from "@zotlit/config/memory-gate";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import type { FakeProcess, SlotMachine } from "./__fixtures__/slot-machine.ts";
import {
  at,
  FakeExit,
  MACHINE_START,
  NO_PAINT,
  slotMachine,
} from "./__fixtures__/slot-machine.ts";
import { DESKTOP_PAINT_ENV } from "./desktop-paint.ts";
import type {
  DesktopSlotStatus,
  HolderStatus,
  QueueTicket,
  SlotOwner,
} from "./desktop-slot.ts";
import {
  acquireDesktopSlot,
  acquireDesktopSlotOrExit,
  ADMISSION_DEADLINE_MS,
  describeHolder,
  describeLeaseEnd,
  describeStatus,
  DESKTOP_ADMISSION,
  DESKTOP_SLOT_ENV,
  DesktopSlotBlockedError,
  EVICTION_GRACE_MS,
  EXIT_ADMISSION_BLOCKED,
  EXIT_LEASE_ENDED,
  findLiveHolder,
  headPlan,
  holdDesktopMutex,
  isHolderAlive,
  KILL_AFTER_MS,
  leaseVerdict,
  NOTICE_MS,
  readDesktopSlotStatus,
  recordDesktopSlotGroup,
  removedExtend,
  removedLeaseFlag,
  renewLease,
  reportDesktopProgress,
  runExitCode,
  SILENCE_LIMIT_MS,
  SLOT_HOST,
} from "./desktop-slot.ts";

import { isErrnoException } from "#errno";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const AUTOMATED: SlotOwner = {
  token: "automated",
  pid: 11,
  command: "pnpm measure:query",
  worktree: "/a",
  enqueuedAt: at(0),
  deadline: at(9 * MINUTE),
  exclusive: true,
  slots: [0],
  admittedAt: at(0),
  silenceMs: 10 * MINUTE,
  leaseEndsAt: at(10 * MINUTE),
  progress: { at: at(0), what: "admitted" },
};

const MANUAL: SlotOwner = {
  token: "manual",
  pid: 12,
  command: "pnpm fixture open",
  worktree: "/a",
  enqueuedAt: at(0),
  deadline: at(9 * MINUTE),
  exclusive: true,
  slots: [0],
  admittedAt: at(0),
  manual: true,
};

const ON_NOTICE: SlotOwner = {
  ...MANUAL,
  leaseEndsAt: at(5 * MINUTE),
  notice: {
    startedAt: at(0),
    endsAt: at(5 * MINUTE),
    waiter: "pid 13 (pnpm measure:startup) in /b",
  },
};

const CAPPED: SlotOwner = {
  ...MANUAL,
  capEndsAt: at(30 * MINUTE),
  leaseEndsAt: at(30 * MINUTE),
};

const WAITER: QueueTicket = {
  seq: 1,
  token: "waiter",
  pid: 13,
  command: "pnpm measure:startup",
  worktree: "/b",
  enqueuedAt: at(MINUTE),
  deadline: at(10 * MINUTE),
  exclusive: true,
};

function epoch(afterStartMs: number): number {
  return MACHINE_START + afterStartMs;
}

function holders(machine: SlotMachine): Promise<HolderStatus[]> {
  return readDesktopSlotStatus({
    dir: machine.dir,
    host: machine.process().host,
  }).then((status) => status.holders);
}

async function waiterPids(machine: SlotMachine): Promise<number[]> {
  const status = await readDesktopSlotStatus({
    dir: machine.dir,
    host: machine.process().host,
  });
  return status.waiters.map((ticket) => ticket.pid);
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(
    () => true,
    () => false,
  );
}

function takeTurn(
  machine: SlotMachine,
  admitted: string[],
  { name, pollMs }: { name: string; pollMs: number },
): { waiter: FakeProcess; done: Promise<void> } {
  const waiter = machine.process();
  const done = waiter
    .acquire({ silenceMs: MINUTE, pollMs, command: name })
    .then((slot) => {
      admitted.push(name);
      slot.release();
    });
  return { waiter, done };
}

function refusal(turn: Promise<unknown>): Promise<unknown> {
  return turn.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("the Lease of an automated holder", () => {
  it.each([
    ["the last progress plus the silence limit", 7 * MINUTE, 17 * MINUTE],
    ["the cap of 2 h after admission", 115 * MINUTE, 2 * HOUR],
  ])("ends at %s", (_name, progressAt, endsAt) => {
    expect(renewLease(AUTOMATED, "a step", epoch(progressAt))).toEqual({
      ...AUTOMATED,
      progress: { at: at(progressAt), what: "a step" },
      leaseEndsAt: at(endsAt),
    });
  });

  it.each([
    ["holds before its end", 10 * MINUTE - 1, "holds"],
    ["ends at its end, whoever waits", 10 * MINUTE, "ends"],
  ] as const)("%s", (_name, now, verdict) => {
    expect(leaseVerdict(AUTOMATED, epoch(now))).toBe(verdict);
  });

  it.each([
    {
      name: "a silence, with the last progress",
      owner: {
        ...AUTOMATED,
        progress: { at: at(2 * MINUTE), what: "the first step" },
      },
      now: 12 * MINUTE,
      reason: `the run made no progress for 10 min, longer than its silence limit of 10 min; the last progress was "the first step" at ${at(2 * MINUTE)}`,
    },
    {
      name: "the cap on total time",
      owner: AUTOMATED,
      now: 2 * HOUR,
      reason: `the run reached the cap of 2 h on total time, counted from admission at ${at(0)}`,
    },
    {
      name: "the end of a notice",
      owner: ON_NOTICE,
      now: 5 * MINUTE,
      reason: `the notice for pid 13 (pnpm measure:startup) in /b ended at ${at(5 * MINUTE)}`,
    },
    {
      name: "the cap of a manual hold",
      owner: CAPPED,
      now: 30 * MINUTE,
      reason: `the manual hold reached its cap of 30 min at ${at(30 * MINUTE)}, counted from admission at ${at(0)}`,
    },
  ])("says why it ended: $name", ({ owner, now, reason }) => {
    expect(describeLeaseEnd(owner, epoch(now))).toBe(reason);
  });
});

describe("the Lease of a manual hold", () => {
  it("records progress and gets no end from it", () => {
    expect(renewLease(MANUAL, "a step", epoch(MINUTE))).toEqual({
      ...MANUAL,
      progress: { at: at(MINUTE), what: "a step" },
    });
  });

  it.each([
    {
      name: "has no end while no run waits, past any old cap",
      owner: MANUAL,
      now: 3 * HOUR,
      verdict: "holds",
    },
    {
      name: "holds during its notice",
      owner: ON_NOTICE,
      now: 5 * MINUTE - 1,
      verdict: "holds",
    },
    {
      name: "yields at the end of its notice",
      owner: ON_NOTICE,
      now: 5 * MINUTE,
      verdict: "yields",
    },
    {
      name: "ends at its cap while no run waits",
      owner: CAPPED,
      now: 30 * MINUTE,
      verdict: "ends",
    },
    {
      name: "ends at its cap during a notice",
      owner: { ...ON_NOTICE, capEndsAt: at(4 * MINUTE) },
      now: 4 * MINUTE,
      verdict: "ends",
    },
  ])("$name", ({ owner, now, verdict }) => {
    expect(leaseVerdict(owner, epoch(now))).toBe(verdict);
  });

  it("fits a notice and the eviction grace inside the default Admission Deadline", () => {
    expect(NOTICE_MS + EVICTION_GRACE_MS + KILL_AFTER_MS).toBeLessThan(
      ADMISSION_DEADLINE_MS,
    );
  });
});

describe("the head waiter", () => {
  const NOTHING = { takeOver: [], evict: [], clear: [], notify: [] };
  const overdueAt = 10 * MINUTE + EVICTION_GRACE_MS + 1;

  function plan(seen: Partial<Parameters<typeof headPlan>[0]>) {
    return headPlan({
      holders: [],
      orphans: [],
      evicting: new Map(),
      now: epoch(MINUTE),
      graceMs: EVICTION_GRACE_MS,
      killAfterMs: KILL_AFTER_MS,
      insideOwnHold: false,
      worktree: "/b",
      ...seen,
    });
  }

  it("takes over the slot of a holder that is gone", () => {
    const gone = { ...AUTOMATED, alive: false };
    expect(plan({ holders: [gone] })).toEqual({ ...NOTHING, takeOver: [gone] });
  });

  it("waits for an automated holder, which never yields", () => {
    expect(plan({ holders: [{ ...AUTOMATED, alive: true }] })).toEqual(NOTHING);
  });

  it("waits through the eviction grace after a Lease end", () => {
    expect(
      plan({
        holders: [{ ...AUTOMATED, alive: true }],
        now: epoch(overdueAt - 1),
      }),
    ).toEqual(NOTHING);
  });

  it.each([
    {
      name: "sends SIGTERM once the grace is over",
      later: 0,
      signal: "SIGTERM",
    },
    {
      name: "waits after SIGTERM",
      signalled: { at: epoch(overdueAt), killed: false },
      later: KILL_AFTER_MS - 1,
    },
    {
      name: "sends SIGKILL to a holder that outlives SIGTERM",
      signalled: { at: epoch(overdueAt), killed: false },
      later: KILL_AFTER_MS,
      signal: "SIGKILL",
    },
    {
      name: "sends nothing more after SIGKILL",
      signalled: { at: epoch(overdueAt), killed: true },
      later: HOUR,
    },
  ] as const)("$name", ({ signalled, later, signal }) => {
    const holder = { ...AUTOMATED, alive: true };
    expect(
      plan({
        holders: [holder],
        evicting: new Map(signalled ? [[holder.token, signalled]] : []),
        now: epoch(overdueAt + later),
      }),
    ).toEqual({ ...NOTHING, evict: signal ? [{ holder, signal }] : [] });
  });

  it("clears a claim without a record only after 10 s", () => {
    expect(
      plan({
        orphans: [
          { index: 0, age: 10 * SECOND },
          { index: 1, age: 10 * SECOND + 1 },
        ],
      }),
    ).toEqual({ ...NOTHING, clear: [1] });
  });

  it("gives notice to a manual hold once", () => {
    const manual = { ...MANUAL, alive: true };
    expect(plan({ holders: [manual] })).toEqual({
      ...NOTHING,
      notify: [manual],
    });
    expect(plan({ holders: [{ ...ON_NOTICE, alive: true }] })).toEqual(NOTHING);
  });

  it("turns away a command that would wait behind the manual hold of its own worktree", () => {
    const manual = { ...MANUAL, alive: true };
    expect(
      plan({ holders: [manual], insideOwnHold: true, worktree: "/a" }),
    ).toEqual({ ...NOTHING, refuse: manual });
    expect(
      plan({ holders: [manual], insideOwnHold: true, worktree: "/b" }),
    ).toEqual({ ...NOTHING, notify: [manual] });
  });
});

describe("the holder's process", () => {
  it("is alive only while its pid names the process that the record names", async () => {
    await using machine = await slotMachine();
    const { host } = machine.process();
    const live = machine.process();
    const ended = machine.process();
    ended.die();
    const reused = machine.process();
    reused.die();
    machine.process({ pid: reused.pid });

    expect(
      await Promise.all(
        [
          { pid: live.pid, processStart: live.start },
          { pid: live.pid },
          { pid: ended.pid, processStart: ended.start },
          { pid: reused.pid, processStart: reused.start },
          { pid: 0 },
        ].map((record) => isHolderAlive(record, host)),
      ),
    ).toEqual([true, true, false, false, false]);
  });
});

describe("what the commands print", () => {
  const status: DesktopSlotStatus = {
    slots: [
      {
        index: 0,
        holder: {
          ...AUTOMATED,
          kind: "automated",
          alive: false,
          overdue: false,
        },
      },
    ],
    holders: [],
    waiters: [WAITER],
  };

  it("describes a holder by its kind", () => {
    expect([
      describeHolder(AUTOMATED, epoch(10 * MINUTE + 1)),
      describeHolder(MANUAL, epoch(0)),
      describeHolder(ON_NOTICE, epoch(0)),
    ]).toEqual([
      `pid 11 (pnpm measure:query) in /a, an Exclusive Hold, admitted ${at(
        0,
      )}, automated, last progress ${at(
        0,
      )} (admitted), silence limit 10 min, Lease ends ${at(
        10 * MINUTE,
      )} (overdue)`,
      `pid 12 (pnpm fixture open) in /a, an Exclusive Hold, admitted ${at(
        0,
      )}, manual hold, no progress yet, yields when a run waits`,
      `pid 12 (pnpm fixture open) in /a, an Exclusive Hold, admitted ${at(
        0,
      )}, manual hold, no progress yet, on notice for pid 13 (pnpm measure:startup) in /b: ends ${at(
        5 * MINUTE,
      )}`,
    ]);
  });

  it("lists the slot, the queue and the Memory Gate", () => {
    expect(describeStatus(status, epoch(0))).toBe(
      [
        `Slot 1: ${describeHolder(AUTOMATED, epoch(0))} (process gone)`,
        "Desktop Queue:",
        `  1. pid 13 (pnpm measure:startup) in /b, for an Exclusive Hold, waiting since ${at(
          MINUTE,
        )}, deadline ${at(10 * MINUTE)}`,
        "Memory Gate: last admitted start none recorded.",
      ].join("\n"),
    );
    expect(
      describeStatus({ slots: [{ index: 0 }], holders: [], waiters: [] }, 0),
    ).toBe(
      "Slot 1: free\nDesktop Queue: empty.\nMemory Gate: last admitted start none recorded.",
    );
  });

  it.each([
    [
      ["run", "--for", "20m", "--", "true"],
      removedLeaseFlag,
      /^--for is gone: .*Run the command again without --for\.$/,
    ],
    [["extend", "20m"], removedExtend, /^extend is gone: .*end the command/],
  ] as const)(
    "rejects a Lease duration, which no hold takes now, and says what to do (%j)",
    (args, removed, message) => {
      expect(removed(args)).toMatch(message);
    },
  );

  it("leaves --for after -- to the command", () => {
    expect(
      removedLeaseFlag(["run", "--", "sh", "--for", "1m"]),
    ).toBeUndefined();
    expect(removedExtend(["run", "--", "extend"])).toBeUndefined();
  });

  it.each([
    ["the command's exit code", { code: 7, signal: null }, 7],
    [
      "128 plus the signal number when a signal ends the command",
      { code: null, signal: "SIGTERM" },
      143,
    ],
  ] as const)("run exits with %s", (_name, end, code) => {
    expect(runExitCode(end)).toBe(code);
  });
});

describe("a free slot", () => {
  it("is taken at once, records its holder and Lease, and is gone after release", async () => {
    await using machine = await slotMachine();
    const run = machine.process();
    const slot = await run.acquire({
      silenceMs: 30 * MINUTE,
      command: "pnpm measure:query",
      worktree: "/work/tree",
    });

    expect(await holders(machine)).toEqual([
      {
        token: slot.owner.token,
        pid: run.pid,
        processStart: run.start,
        pgid: run.pid,
        pgidStart: run.start,
        command: "pnpm measure:query",
        worktree: "/work/tree",
        enqueuedAt: at(0),
        deadline: at(ADMISSION_DEADLINE_MS),
        exclusive: true,
        slots: [0],
        admittedAt: at(0),
        silenceMs: 30 * MINUTE,
        leaseEndsAt: at(30 * MINUTE),
        progress: { at: at(0), what: "admitted" },
        kind: "automated",
        alive: true,
        overdue: false,
      },
    ]);
    expect(run.host.env[DESKTOP_SLOT_ENV]).toBe(slot.owner.token);
    slot.release();
    expect(await holders(machine)).toEqual([]);
    expect(run.host.env[DESKTOP_SLOT_ENV]).toBeUndefined();
  });
});

describe("the Desktop Queue", () => {
  it("passes the slot on in enqueue order, not poll order", async () => {
    await using machine = await slotMachine();
    const held = await machine.process().acquire({ silenceMs: 30 * MINUTE });
    const admitted: string[] = [];
    const turns: Promise<void>[] = [];
    for (const [name, pollMs] of [
      ["first", 200],
      ["second", 20],
      ["third", 5],
    ] as const) {
      const { waiter, done } = takeTurn(machine, admitted, { name, pollMs });
      turns.push(done);
      await machine.settled();
      expect(waiter.logs.at(-1)).toContain(
        `waiting at position ${turns.length} of ${turns.length}`,
      );
    }

    held.release();
    await machine.advance(199);
    expect(admitted).toEqual([]);
    await machine.advance(1);
    await Promise.all(turns);
    expect(admitted).toEqual(["first", "second", "third"]);
  });

  it("reaps the ticket of a dead waiter", async () => {
    await using machine = await slotMachine();
    const held = await machine.process().acquire({ silenceMs: 30 * MINUTE });
    const doomed = machine.process();
    void doomed.acquire({ silenceMs: MINUTE });
    await machine.settled();
    expect(await waiterPids(machine)).toEqual([doomed.pid]);
    doomed.die();

    const next = machine.process();
    const turn = next.acquire({ silenceMs: MINUTE, pollMs: 10 });
    await machine.settled();
    expect(await readdir(join(machine.dir, "queue"))).toHaveLength(1);
    held.release();
    await machine.advance(10);
    using slot = await turn;
    expect(slot.owner.pid).toBe(next.pid);
  });

  it("sends a waiter whose ticket was removed to the back of the queue", async () => {
    await using machine = await slotMachine();
    const held = await machine.process().acquire({ silenceMs: 30 * MINUTE });
    const admitted: string[] = [];
    const front = takeTurn(machine, admitted, { name: "front", pollMs: 10 });
    await machine.settled();
    const behind = takeTurn(machine, admitted, { name: "behind", pollMs: 10 });
    await machine.settled();
    const [name] = await readdir(join(machine.dir, "queue"));
    await rm(join(machine.dir, "queue", name!));

    await machine.advance(10);
    expect(await waiterPids(machine)).toEqual([
      behind.waiter.pid,
      front.waiter.pid,
    ]);
    held.release();
    await machine.advance(20);
    await Promise.all([front.done, behind.done]);
    expect(admitted).toEqual(["behind", "front"]);
    expect(
      front.waiter.logs.filter((message) =>
        message.includes("ticket was removed"),
      ),
    ).toEqual([
      "Desktop Slot: this waiter's ticket was removed; joining the back of the Desktop Queue.",
    ]);
  });

  it("gives up at the Admission Deadline, naming the automated holder, which got no notice, and the waiters ahead", async () => {
    await using machine = await slotMachine();
    const holder = machine.process();
    await holder.acquire({ silenceMs: 30 * MINUTE, command: "holder" });
    const ahead = machine.process();
    void ahead.acquire({ silenceMs: MINUTE, command: "ahead" });
    await machine.settled();
    const late = machine.process();
    const error = refusal(
      late.acquire({ silenceMs: MINUTE, waitMs: 3 * MINUTE }),
    );

    await machine.advance(3 * MINUTE);
    expect(await error).toEqual(
      new DesktopSlotBlockedError(
        [
          `Desktop Slot: not admitted within 3 min (Admission Deadline ${at(
            3 * MINUTE,
          )}); slots held by:`,
          `  - pid ${holder.pid} (holder) in /worktree/${
            holder.pid
          }, an Exclusive Hold, admitted ${at(
            0,
          )}, automated, last progress ${at(
            0,
          )} (admitted), silence limit 30 min, Lease ends ${at(30 * MINUTE)}`,
          "Ahead in the Desktop Queue:",
          `  1. pid ${ahead.pid} (ahead) in /worktree/${
            ahead.pid
          }, for an Exclusive Hold, waiting since ${at(0)}, deadline ${at(
            ADMISSION_DEADLINE_MS,
          )}`,
          `Report this as blocked by the Desktop Slot, held by pid ${
            holder.pid
          } (holder), not as a test failure. Exit 75.`,
        ].join("\n"),
      ),
    );
    expect(await waiterPids(machine)).toEqual([ahead.pid]);
    expect((await holders(machine))[0]?.notice).toBeUndefined();
    expect(machine.signals).toEqual([]);
  });

  it("gives up at the Admission Deadline when it comes before the next poll", async () => {
    await using machine = await slotMachine();
    await machine.process().acquire({ silenceMs: 30 * MINUTE });
    const gaveUpAt = machine
      .process()
      .acquire({ silenceMs: MINUTE, waitMs: 100, pollMs: MINUTE })
      .then(
        () => undefined,
        () => machine.now(),
      );

    await machine.advance(MINUTE);
    expect(await gaveUpAt).toBe(epoch(100));
  });

  it("ends the run with exit 75 when the caller asks for an exit", async () => {
    await using machine = await slotMachine();
    await using stack = new AsyncDisposableStack();
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    stack.defer(() => printed.mockRestore());
    await machine.process().acquire({ silenceMs: 30 * MINUTE });
    const late = machine.process();
    const ended = refusal(
      late.run((host) =>
        acquireDesktopSlotOrExit({
          dir: machine.dir,
          host,
          paintHost: NO_PAINT,
          command: "late",
          worktree: "/late",
          silenceMs: MINUTE,
          waitMs: MINUTE,
          log: () => {},
        }),
      ),
    );

    await machine.advance(MINUTE);
    expect(await ended).toEqual(new FakeExit(EXIT_ADMISSION_BLOCKED));
    expect(machine.exits.get(late.pid)).toBe(EXIT_ADMISSION_BLOCKED);
    expect(printed).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Desktop Slot: not admitted within 1 min"),
    );
  });
});

describe("one Desktop Slot", () => {
  it("waits for a legacy holder beyond slot zero and refuses to reuse a legacy non-exclusive hold", async () => {
    await using machine = await slotMachine();
    const old = machine.process();
    await mkdir(join(machine.dir, "slot-2"));
    await writeFile(
      join(machine.dir, "slot-2", "owner.json"),
      JSON.stringify({
        token: "legacy",
        pid: old.pid,
        processStart: old.start,
        command: "holder",
        worktree: "/old",
        admittedAt: at(0),
        silenceMs: 30 * MINUTE,
        leaseEndsAt: at(30 * MINUTE),
      }),
    );
    const error = refusal(
      machine.process().acquire({ silenceMs: MINUTE, waitMs: MINUTE }),
    );
    await machine.advance(MINUTE);
    expect(await error).toMatchObject({
      message: stringContaining(`pid ${old.pid} (holder)`),
    });

    const child = machine.process({ env: { [DESKTOP_SLOT_ENV]: "legacy" } });
    await expect(child.acquire({ silenceMs: MINUTE })).rejects.toThrow(
      `Desktop Slot: pid ${
        old.pid
      } (holder) has a hold from the old Desktop Slot pool. End that command and start it again with the current pnpm desktop-slot run.`,
    );
    expect((await holders(machine)).map((holder) => holder.pid)).toEqual([
      old.pid,
    ]);
  });
});

describe("the desktop mutex", () => {
  const path = (machine: SlotMachine) => join(machine.dir, "registry.lock");
  const hold = (
    machine: SlotMachine,
    options: { staleMs?: number } = {},
  ): Promise<Disposable> =>
    machine.process().run((host) =>
      holdDesktopMutex("registry.lock", {
        dir: machine.dir,
        host,
        ...options,
      }),
    );

  it("lets a second holder in only after the first releases", async () => {
    await using machine = await slotMachine();
    const first = await hold(machine);
    let entered = false;
    const second = hold(machine).then((held) => {
      entered = true;
      return held;
    });

    await machine.advance(SECOND);
    expect(entered).toBe(false);
    first[Symbol.dispose]();
    await machine.advance(20);
    using _held = await second;
    expect(entered).toBe(true);
  });

  it("breaks a mutex older than its stale time", async () => {
    await using machine = await slotMachine();
    await mkdir(path(machine));
    await writeFile(join(path(machine), "dead-owner"), "");
    await machine.stamp(path(machine), MINUTE);
    const second = hold(machine, { staleMs: 30 * SECOND });

    await machine.advance(20);
    using _held = await second;
    expect(await exists(join(path(machine), "dead-owner"))).toBe(false);
  });

  it("is left alone by an owner whose stale mutex another broke", async () => {
    await using machine = await slotMachine();
    const stale = await hold(machine);
    await machine.stamp(path(machine), MINUTE);
    const second = hold(machine, { staleMs: 30 * SECOND });
    await machine.advance(20);
    const current = await second;

    stale[Symbol.dispose]();
    expect(await exists(path(machine))).toBe(true);
    current[Symbol.dispose]();
    expect(await exists(path(machine))).toBe(false);
  });
});

describe("a dead holder", () => {
  it.each([
    ["whose process is gone", false],
    ["whose pid now belongs to a new process", true],
  ])("%s is taken over, and nothing is signalled", async (_name, pidReused) => {
    await using machine = await slotMachine();
    const crashed = machine.process();
    await crashed.acquire({ silenceMs: MINUTE, command: "crashed" });
    crashed.die();
    if (pidReused) machine.process({ pid: crashed.pid });

    const next = machine.process();
    using slot = await next.acquire({ silenceMs: MINUTE });
    expect(slot.owner.pid).toBe(next.pid);
    expect(next.logs).toEqual([
      `Desktop Slot: pid ${crashed.pid} (crashed) is gone; taking over ${join(
        machine.dir,
        "slot-0",
      )}.`,
    ]);
    expect(machine.signals).toEqual([]);
  });

  it("includes a claim that died before it wrote its record", async () => {
    await using machine = await slotMachine();
    await mkdir(join(machine.dir, "slot-0"));
    await machine.stamp(join(machine.dir, "slot-0"), MINUTE);
    const next = machine.process();
    using slot = await next.acquire({ silenceMs: MINUTE });
    expect(slot.owner.pid).toBe(next.pid);
  });

  describe("whose command's process group lives on", () => {
    async function orphanGroup(machine: SlotMachine) {
      const wrapper = machine.process();
      const slot = await wrapper.acquire({ manual: true, command: "sh" });
      const leader = machine.process();
      const member = machine.process({ pgid: leader.pid });
      await recordDesktopSlotGroup(slot.owner.token, leader.pid, {
        dir: machine.dir,
        host: wrapper.host,
      });
      wrapper.die();
      return { leader, member };
    }

    it("is ended before the waiter takes the slot", async () => {
      await using machine = await slotMachine();
      const { leader } = await orphanGroup(machine);
      const next = machine.process();
      using slot = await next.acquire({ silenceMs: MINUTE });

      expect(slot.owner.pid).toBe(next.pid);
      expect(machine.signals).toEqual([
        { from: next.pid, target: -leader.pid, signal: "SIGTERM" },
      ]);
      expect(next.host.alive(-leader.pid)).toBe(false);
      expect(next.logs.join("\n")).toContain(
        `the process group ${leader.pid} of pid`,
      );
    });

    it("is never signalled when its leader's pid now names another process", async () => {
      await using machine = await slotMachine();
      const { leader, member } = await orphanGroup(machine);
      leader.die();
      machine.process({ pid: leader.pid });
      const next = machine.process();
      using slot = await next.acquire({ silenceMs: MINUTE });

      expect(slot.owner.pid).toBe(next.pid);
      expect(machine.signals).toEqual([]);
      expect(next.host.alive(member.pid)).toBe(true);
    });
  });
});

describe("an automated holder", () => {
  it("renews its Lease on its own progress and on the progress of a child that has its token", async () => {
    await using machine = await slotMachine();
    const run = machine.process();
    using slot = await run.acquire({ silenceMs: 10 * MINUTE });
    await machine.advance(7 * MINUTE);
    slot.progress("first step");
    expect((await holders(machine))[0]).toMatchObject({
      progress: { at: at(7 * MINUTE), what: "first step" },
      leaseEndsAt: at(17 * MINUTE),
    });

    const child = machine.process({ env: { ...run.host.env } });
    await machine.advance(MINUTE);
    reportDesktopProgress("a nested step", {
      dir: machine.dir,
      host: child.host,
    });
    expect((await holders(machine))[0]).toMatchObject({
      progress: { at: at(8 * MINUTE), what: "a nested step" },
      leaseEndsAt: at(18 * MINUTE),
    });
  });

  it("ends itself with exit 76 after a silence, naming the silence and the last progress", async () => {
    await using machine = await slotMachine();
    const run = machine.process();
    const slot = await run.acquire({
      silenceMs: 5 * MINUTE,
      command: "pnpm measure:query",
    });
    await machine.advance(MINUTE);
    slot.progress("the first step");

    await machine.advance(5 * MINUTE - 1);
    expect(machine.exits.size).toBe(0);
    await machine.advance(1);
    expect(machine.exits.get(run.pid)).toBe(EXIT_LEASE_ENDED);
    expect(run.logs).toEqual([
      `Desktop Slot: the Lease of pid ${
        run.pid
      } (pnpm measure:query) ended: the run made no progress for 5 min, longer than its silence limit of 5 min; the last progress was "the first step" at ${at(
        MINUTE,
      )}. Ending this run with exit 76.`,
    ]);
    expect(await holders(machine)).toEqual([]);
  });

  it("keeps its slot through a healthy run of 60 min", async () => {
    await using machine = await slotMachine();
    const run = machine.process();
    using slot = await run.acquire({
      silenceMs: SILENCE_LIMIT_MS.e2e,
      pollMs: MINUTE,
    });
    for (let step = 1; step <= 12; step++) {
      await machine.advance(5 * MINUTE);
      slot.progress(`step ${step}`);
    }

    expect(machine.exits.size).toBe(0);
    expect(run.logs).toEqual([]);
    expect((await holders(machine))[0]).toMatchObject({
      pid: run.pid,
      progress: { at: at(HOUR), what: "step 12" },
    });
  });

  it("is evicted by the head waiter when it ignores its Lease end and SIGTERM", async () => {
    await using machine = await slotMachine();
    const hung = machine.process({ stubborn: true });
    await hung.acquire({
      silenceMs: 10 * MINUTE,
      command: "hung",
      onLeaseEnd: () => {},
    });
    await machine.advance(8 * MINUTE);
    const next = machine.process();
    const turn = next.acquire({ silenceMs: MINUTE });

    await machine.advance(2 * MINUTE + EVICTION_GRACE_MS);
    expect(machine.signals).toEqual([]);
    await machine.advance(2 * SECOND);
    const sigterm = [
      { from: next.pid, target: -hung.pid, signal: "SIGTERM" },
      { from: next.pid, target: hung.pid, signal: "SIGTERM" },
    ];
    expect(machine.signals).toEqual(sigterm);
    expect(next.logs.at(-1)).toBe(
      `Desktop Slot: the Lease of pid ${hung.pid} (hung) ended at ${at(
        10 * MINUTE,
      )}, and the holder is still running 2 min later; evicting pid ${
        hung.pid
      }.`,
    );
    await machine.advance(KILL_AFTER_MS + 2 * SECOND);
    expect(machine.signals).toEqual([
      ...sigterm,
      { from: next.pid, target: -hung.pid, signal: "SIGKILL" },
      { from: next.pid, target: hung.pid, signal: "SIGKILL" },
    ]);
    using slot = await turn;
    expect(slot.owner.pid).toBe(next.pid);
  });

  it("starts its Lease after the Memory Gate, so no waiter evicts it there", async () => {
    await using machine = await slotMachine();
    const gate = machine.latch<boolean>();
    const holder = machine.process({ memoryGate: () => gate.wait() });
    const admitted = holder.acquire({ silenceMs: 30 * MINUTE });
    await machine.settled();
    expect((await holders(machine))[0]?.leaseEndsAt).toBe(
      at(ADMISSION_DEADLINE_MS + 30 * MINUTE),
    );

    await machine.advance(33 * MINUTE);
    const error = refusal(
      machine.process().acquire({ silenceMs: MINUTE, waitMs: MINUTE }),
    );
    await machine.advance(MINUTE);
    expect(await error).toBeInstanceOf(DesktopSlotBlockedError);
    expect(machine.signals).toEqual([]);

    gate.open(true);
    using slot = await admitted;
    expect(slot.owner).toMatchObject({
      pid: holder.pid,
      admittedAt: at(34 * MINUTE),
      leaseEndsAt: at(64 * MINUTE),
    });
    expect(holder.host.env[MEMORY_GATE_ADMITTED_ENV]).toBe("1");
  });
});

describe("a manual hold", () => {
  it("has no end while no run waits, past any old cap", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    using _slot = await manual.acquire({ manual: true, pollMs: MINUTE });

    await machine.advance(3 * HOUR);
    expect(machine.exits.size).toBe(0);
    const [holder] = await holders(machine);
    expect(holder).toMatchObject({
      pid: manual.pid,
      kind: "manual",
      overdue: false,
    });
    expect(holder?.leaseEndsAt).toBeUndefined();
  });

  it("gets 5 min of notice from a waiting run, ends with exit 76, and the run is admitted", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    await manual.acquire({ manual: true, command: "manual" });
    const next = machine.process();
    const turn = next.acquire({
      silenceMs: MINUTE,
      command: "next",
      worktree: "/b",
    });
    await machine.settled();
    expect(next.logs[0]).toBe(
      `Desktop Slot: gave the manual hold of pid ${
        manual.pid
      } (manual) 5 min of notice; it ends at ${at(
        NOTICE_MS,
      )}, and then this run can take its slot.`,
    );

    await machine.advance(NOTICE_MS - 1);
    expect(manual.logs).toEqual([
      `Desktop Slot: pid ${
        next.pid
      } (next) in /b waits for a slot. This manual hold ends at ${at(
        NOTICE_MS,
      )}, in 298 s; save your work. It then ends its command's process group with exit 76.`,
    ]);
    expect(machine.exits.size).toBe(0);
    await machine.advance(2 * SECOND);
    expect(machine.exits.get(manual.pid)).toBe(EXIT_LEASE_ENDED);
    expect(manual.logs.at(-1)).toBe(
      `Desktop Slot: the Lease of pid ${
        manual.pid
      } (manual) ended: the notice for pid ${
        next.pid
      } (next) in /b ended at ${at(NOTICE_MS)}. Ending this run with exit 76.`,
    );
    using slot = await turn;
    expect(slot.owner.pid).toBe(next.pid);
  });

  it("turns away a command from its own worktree at once, naming the token that runs inside it", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    using held = await manual.acquire({
      manual: true,
      command: "sleep 86400",
      worktree: "/a",
    });
    const options = {
      manual: true,
      insideOwnHold: true,
      command: "obsidian-vault open",
      worktree: "/a",
    } as const;

    await expect(machine.process().acquire(options)).rejects.toThrow(
      new DesktopSlotBlockedError(
        `Desktop Slot: the manual hold of pid ${
          manual.pid
        } (sleep 86400) in this worktree has the Desktop Slot, so obsidian-vault open would wait behind it. Run the command inside that hold: prefix it with ${
          DESKTOP_SLOT_ENV
        }=${held.owner.token}.`,
      ),
    );
    expect(machine.now()).toBe(epoch(0));
    expect((await holders(machine))[0]?.notice).toBeUndefined();

    const inside = machine.process({
      env: { [DESKTOP_SLOT_ENV]: held.owner.token },
    });
    using slot = await inside.acquire(options);
    expect(slot.reused).toBe(true);
  });

  it("ends at its cap with exit 76 while no run waits", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    await manual.acquire({ manual: true, capMs: 30 * MINUTE });
    const [holder] = await holders(machine);
    expect(holder).toMatchObject({
      capEndsAt: at(30 * MINUTE),
      leaseEndsAt: at(30 * MINUTE),
    });

    await machine.advance(30 * MINUTE - 1);
    expect(machine.exits.size).toBe(0);
    await machine.advance(2 * SECOND);
    expect(machine.exits.get(manual.pid)).toBe(EXIT_LEASE_ENDED);
  });

  it("gets a notice that ends no later than its cap", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    await manual.acquire({ manual: true, capMs: 30 * MINUTE });
    await machine.advance(28 * MINUTE);
    const turn = machine.process().acquire({ silenceMs: MINUTE });
    await machine.settled();
    expect((await holders(machine))[0]?.leaseEndsAt).toBe(at(30 * MINUTE));

    await machine.advance(2 * MINUTE + 2 * SECOND);
    expect(machine.exits.get(manual.pid)).toBe(EXIT_LEASE_ENDED);
    using _slot = await turn;
  });

  it("tells the waiter and the holder the end at the cap when it comes before the end of the notice", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    await manual.acquire({
      manual: true,
      capMs: 30 * MINUTE,
      command: "manual",
    });
    await machine.advance(29 * MINUTE);
    const next = machine.process();
    const turn = next.acquire({
      silenceMs: MINUTE,
      command: "next",
      worktree: "/b",
    });
    await machine.settled();
    expect(next.logs[0]).toBe(
      `Desktop Slot: gave the manual hold of pid ${
        manual.pid
      } (manual) 1 min of notice; it ends at ${at(
        30 * MINUTE,
      )}, and then this run can take its slot.`,
    );

    await machine.advance(2 * SECOND);
    expect(manual.logs[0]).toContain(
      `This manual hold ends at ${at(30 * MINUTE)}, in `,
    );
    await machine.advance(MINUTE);
    using _slot = await turn;
  });

  it("passes the Memory Gate in the gate dir of its admission", async () => {
    await using machine = await slotMachine();
    const dirs: string[] = [];
    const holder = machine.process({
      memoryGate: ({ dir }) => {
        dirs.push(dir);
        return Promise.resolve(true);
      },
    });
    using _slot = await holder.acquire({
      manual: true,
      admission: {
        ...DESKTOP_ADMISSION,
        display: false,
        gateDir: () => "/the/machine/gate",
      },
    });
    expect(dirs).toEqual(["/the/machine/gate"]);
  });

  it("goes on when no run waits at the end of its notice", async () => {
    await using machine = await slotMachine();
    const manual = machine.process();
    using _slot = await manual.acquire({ manual: true });
    const error = refusal(
      machine.process().acquire({ silenceMs: MINUTE, waitMs: MINUTE }),
    );
    await machine.advance(MINUTE);
    expect(await error).toBeInstanceOf(DesktopSlotBlockedError);

    await machine.advance(NOTICE_MS - MINUTE);
    expect(manual.logs.at(-1)).toBe(
      "Desktop Slot: no run waits any more, so this manual hold goes on; it yields again when a run waits.",
    );
    expect(machine.exits.size).toBe(0);
    const [holder] = await holders(machine);
    expect(holder?.notice).toBeUndefined();
    expect(holder?.leaseEndsAt).toBeUndefined();
  });
});

describe("a child of the holder", () => {
  it("reuses the slot at once and leaves it held", async () => {
    await using machine = await slotMachine();
    const holder = machine.process();
    using _slot = await holder.acquire({ silenceMs: 30 * MINUTE });
    const child = machine.process({ env: { ...holder.host.env } });
    const inner = await child.acquire({ silenceMs: MINUTE });

    expect(inner.reused).toBe(true);
    inner.release();
    expect((await holders(machine)).map((each) => each.pid)).toEqual([
      holder.pid,
    ]);
  });

  it("joins the queue once the holder's Lease has ended", async () => {
    await using machine = await slotMachine();
    const holder = machine.process();
    using slot = await holder.acquire({
      silenceMs: 10 * MINUTE,
      onLeaseEnd: () => {},
    });
    const child = machine.process({ env: { ...holder.host.env } });
    await machine.advance(10 * MINUTE);

    expect(
      await findLiveHolder(slot.owner.token, {
        dir: machine.dir,
        host: child.host,
      }),
    ).toBeUndefined();
    const error = refusal(child.acquire({ silenceMs: MINUTE, waitMs: MINUTE }));
    await machine.advance(MINUTE);
    expect(await error).toBeInstanceOf(DesktopSlotBlockedError);
    expect((await holders(machine)).map((each) => each.pid)).toEqual([
      holder.pid,
    ]);
  });

  it("acquires normally when the inherited token is not the holder's", async () => {
    await using machine = await slotMachine();
    const run = machine.process({ env: { [DESKTOP_SLOT_ENV]: "stale" } });
    using slot = await run.acquire({ silenceMs: MINUTE });
    expect(slot.reused).toBe(false);
  });
});

const REAL_PROCESS_LIMIT_MS = 60_000;
const TEST_ADMISSION = {
  ...DESKTOP_ADMISSION,
  memoryGate: false,
  tokenEnv: "ZOTLIT_TEST_DESKTOP_SLOT",
};
const MODULE = new URL("./desktop-slot.ts", import.meta.url).href;
const SCRIPT = join(import.meta.dirname, "../scripts/desktop-slot.ts");

interface Started {
  child: ChildProcess;
  output: () => string;
  seen: (pattern: RegExp) => Promise<string>;
}

describe.skipIf(process.env.GITHUB_ACTIONS === "true")(
  "real processes",
  { timeout: REAL_PROCESS_LIMIT_MS },
  () => {
    function cleanup(): AsyncDisposableStack {
      const stack = new AsyncDisposableStack();
      onTestFinished(() => stack.disposeAsync());
      return stack;
    }

    async function stateDir(stack: AsyncDisposableStack): Promise<string> {
      const dir = await mkdtemp(join(tmpdir(), "desktop-slot-"));
      stack.defer(() => rm(dir, { recursive: true, force: true }));
      return dir;
    }

    function endGroup(pgid: number): void {
      try {
        process.kill(-pgid, "SIGKILL");
      } catch (error) {
        if (!isErrnoException(error, "ESRCH")) throw error;
      }
    }

    function start(
      stack: AsyncDisposableStack,
      dir: string,
      [command, ...args]: readonly [string, ...string[]],
    ): Started {
      const child = spawn(command, args, {
        env: {
          ...process.env,
          [DESKTOP_DIR_ENV]: dir,
          [DESKTOP_SLOT_ENV]: "",
          [MEMORY_GATE_ENV]: "off",
          [DESKTOP_PAINT_ENV]: "off",
        },
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
      stack.defer(() => endGroup(child.pid!));
      let output = "";
      const streams = [child.stdout, child.stderr];
      for (const stream of streams) {
        stream.on("data", (chunk: Buffer) => (output += String(chunk)));
      }
      return {
        child,
        output: () => output,
        seen: (pattern) =>
          new Promise<string>((resolve, reject) => {
            const off = () => {
              for (const stream of streams) stream.off("data", check);
              child.off("close", closed);
            };
            const check = () => {
              const match = pattern.exec(output);
              if (!match) return;
              off();
              resolve(match[0]);
            };
            const closed = () => {
              off();
              reject(new Error(`ended before ${String(pattern)}: ${output}`));
            };
            for (const stream of streams) stream.on("data", check);
            child.on("close", closed);
            check();
          }),
      };
    }

    it("two processes that race for the slot hold it one after the other", async () => {
      const stack = cleanup();
      const dir = await stateDir(stack);
      const racers = ["a", "b"].map((name) =>
        start(stack, dir, [
          process.execPath,
          "--input-type=module",
          "-e",
          `const slot = await import(${JSON.stringify(MODULE)});
console.log("ready");
await new Promise((resolve) => process.stdin.once("data", resolve));
const held = await slot.acquireDesktopSlot(${JSON.stringify({ command: name, worktree: `/${name}`, silenceMs: MINUTE, pollMs: 10 })});
console.log("held");
await new Promise((resolve) => process.stdin.on("end", resolve));
held.release();`,
        ]),
      );
      await Promise.all(racers.map((racer) => racer.seen(/^ready$/m)));

      for (const racer of racers) racer.child.stdin!.write("go\n");
      const first = await Promise.race(
        racers.map((racer) => racer.seen(/^held$/m).then(() => racer)),
      );
      const second = racers.find((racer) => racer !== first)!;
      expect(
        await second.seen(/^held$|waiting at position 1 of 1.*/m),
      ).toContain("slots held by:");
      expect(
        (await readDesktopSlotStatus({ dir })).holders.map((each) => each.pid),
      ).toEqual([first.child.pid]);

      const exits = racers.map((racer) => once(racer.child, "exit"));
      first.child.stdin!.end();
      await second.seen(/^held$/m);
      second.child.stdin!.end();
      expect(
        (await Promise.all(exits)).map(([code]) => code as number),
      ).toEqual([0, 0]);
    });

    it("a waiter reads the process table, ends the process group that a dead holder left, and takes the slot", async () => {
      const stack = cleanup();
      const dir = await stateDir(stack);
      const command = start(stack, dir, [
        "sh",
        "-c",
        "sleep 600 & echo started; wait",
      ]);
      const exited = once(command.child, "exit");
      const closed = once(command.child, "close");
      await command.seen(/^started$/m);
      const crashed = spawn("sh", ["-c", ":"]);
      await once(crashed, "exit");
      await mkdir(join(dir, "slot-0"));
      await writeFile(
        join(dir, "slot-0", "owner.json"),
        JSON.stringify({
          token: "crashed",
          pid: crashed.pid,
          command: "crashed",
          worktree: "/crashed",
        }),
      );
      await recordDesktopSlotGroup("crashed", command.child.pid!, { dir });

      const messages: string[] = [];
      using slot = await acquireDesktopSlot({
        admission: TEST_ADMISSION,
        dir,
        command: "next",
        worktree: "/next",
        silenceMs: MINUTE,
        signals: false,
        paintHost: NO_PAINT,
        log: (message) => messages.push(message),
      });

      expect(slot.owner.pid).toBe(process.pid);
      expect(messages.join("\n")).toContain(
        `pid ${crashed.pid} (crashed) is gone`,
      );
      expect(messages.join("\n")).toContain(
        `the process group ${command.child.pid} of pid`,
      );
      expect((await exited)[1]).toBe("SIGTERM");
      await closed;
    });

    it("the run command holds the slot while its command runs, gives it the token, and passes its exit code through", async () => {
      const stack = cleanup();
      const dir = await stateDir(stack);
      const owner = join(dir, "slot-0", "owner.json");
      const run = start(stack, dir, [
        process.execPath,
        SCRIPT,
        "run",
        "--exclusive",
        "--",
        process.execPath,
        "-e",
        `console.log(require("node:fs").existsSync(process.argv[1]) ? "held" : "free", process.env.${DESKTOP_SLOT_ENV} ? "token" : "none"); process.exit(7);`,
        owner,
      ]);

      const code = await new Promise<number | null>((resolve) =>
        run.child.once("close", resolve),
      );
      expect(run.output().trim()).toBe("held token");
      expect(code).toBe(7);
      expect(await exists(owner)).toBe(false);
    });

    it("the run command ends its command's whole process group at the end of a notice, exits 76, and the waiter is admitted", async () => {
      const stack = cleanup();
      const dir = await stateDir(stack);
      const run = start(stack, dir, [
        process.execPath,
        SCRIPT,
        "run",
        "--",
        "sh",
        "-c",
        "sleep 600 & echo $$; wait",
      ]);
      const closed = once(run.child, "close");
      const group = Number(await run.seen(/^\d+$/m));
      stack.defer(() => endGroup(group));

      using slot = await acquireDesktopSlot({
        admission: TEST_ADMISSION,
        dir,
        command: "next",
        worktree: "/next",
        silenceMs: MINUTE,
        pollMs: 10,
        signals: false,
        paintHost: NO_PAINT,
        log: () => {},
        host: { ...SLOT_HOST, now: () => SLOT_HOST.now() - NOTICE_MS },
      });

      expect(slot.owner.pid).toBe(process.pid);
      expect((await closed)[0]).toBe(EXIT_LEASE_ENDED);
      expect(run.output()).toContain(
        "waits for a slot. This manual hold ends at",
      );
      expect(run.output()).toContain("ending the command's process group");
    });
  },
);
