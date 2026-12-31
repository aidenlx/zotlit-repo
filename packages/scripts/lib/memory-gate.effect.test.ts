import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";

import {
  BACKFILL_BOUND_MS,
  GATE_OWNER_ENV,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  MemoryGateClosedError,
  memoryGateTicket,
  passMemoryGate,
  recordAdmittedRun,
} from "@zotlit/config/memory-gate";
import { MEMORY_CONFIG_ENV } from "@zotlit/config/memory-host";

const probe = vi.hoisted(() =>
  vi.fn<typeof import("node:child_process").execFile>(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: probe,
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const OWNER_NAME = "session-a";
const OWNER = `named:${OWNER_NAME}`;
let dir: string;
function pressure(level: number) {
  probe.mockImplementation((...args) => {
    const callback = args[3];
    queueMicrotask(() => callback?.(null, String(level), ""));
    return new ChildProcess();
  });
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memory-gate-effect-"));
  vi.stubEnv(MEMORY_GATE_ENV, "");
  vi.stubEnv(MEMORY_GATE_ADMITTED_ENV, "");
  vi.stubEnv(GATE_OWNER_ENV, OWNER_NAME);
  vi.stubEnv(MEMORY_CONFIG_ENV, join(dir, "memory.json"));
  Object.defineProperty(process, "platform", { value: "darwin" });
  pressure(2);
  recordAdmittedRun(dir, process.ppid);
});
afterEach(() => {
  vi.unstubAllEnvs();
  Object.defineProperty(process, "platform", platform);
  rmSync(dir, { recursive: true, force: true });
});

it.effect("expires at the Admission Deadline on the Effect clock", () =>
  Effect.gen(function* () {
    const logs = yield* Queue.unbounded<string>();
    const fiber = yield* Effect.forkChild(
      Effect.exit(
        passMemoryGate({
          dir,
          deadline: 1000,
          log: (message) => {
            Queue.offerUnsafe(logs, message);
          },
        }),
      ),
    );
    const item = yield* Queue.take(logs);
    expect(item).toContain("macOS memory pressure is warning");
    yield* TestClock.adjust(1000);
    const fiberResult = yield* Fiber.join(fiber);
    expect(fiberResult).toEqual(
      Exit.fail(
        new MemoryGateClosedError(
          "macOS memory pressure is warning, and 1 admitted run is still running",
        ),
      ),
    );
    pressure(1);
    const passMemoryGateResult = yield* passMemoryGate({ dir });
    expect(passMemoryGateResult).toBe(true);
  }),
);

it.effect(
  "ends its last sleep at the Admission Deadline, not a poll later",
  () =>
    Effect.gen(function* () {
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({
            dir,
            deadline: 100,
            pollMs: 2000,
            log: (message) => {
              Queue.offerUnsafe(logs, message);
            },
          }),
        ),
      );
      yield* Queue.take(logs);
      yield* TestClock.adjust(100);
      expect(fiber.pollUnsafe()).toBeDefined();
      const fiberResult = yield* Fiber.join(fiber);
      expect(Exit.isFailure(fiberResult)).toBe(true);
    }),
);

it.effect(
  "on macOS, starts a lone run under pressure, and keeps it waiting with loneRunWaits",
  () =>
    Effect.gen(function* () {
      rmSync(join(dir, "memory-running"), { recursive: true });
      const logs: string[] = [];
      const lone = yield* passMemoryGate({
        dir,
        deadline: 1000,
        log: (message) => logs.push(message),
      });
      expect(lone).toBe(true);
      expect(logs).toEqual([
        "Memory Gate: warning: macOS memory pressure is warning, with no other admitted run to wait for; this run starts.",
      ]);
      rmSync(join(dir, "memory-running"), { recursive: true });
      writeFileSync(join(dir, "memory.json"), '{"loneRunWaits": true}');
      const fiber = yield* Effect.forkChild(
        Effect.exit(passMemoryGate({ dir, deadline: 1000, log: () => {} })),
      );
      yield* TestClock.adjust(1000);
      const fiberResult = yield* Fiber.join(fiber);
      expect(fiberResult).toEqual(
        Exit.fail(
          new MemoryGateClosedError("macOS memory pressure is warning"),
        ),
      );
    }),
);

it.effect(
  "keeps a run that measures alone waiting for a running run, and lets a later run start",
  () =>
    Effect.gen(function* () {
      pressure(1);
      rmSync(join(dir, "memory-running"), { recursive: true });
      const older = join(dir, "memory-queue", "0-older.json");
      mkdirSync(join(dir, "memory-queue"));
      writeFileSync(
        older,
        JSON.stringify({ pid: process.ppid, deadline: 1000, token: "older" }),
      );
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({
            alone: true,
            dir,
            deadline: 1000,
            pollMs: 100,
            log: (message) => {
              Queue.offerUnsafe(logs, message);
            },
          }),
        ),
      );
      const queued = yield* Queue.take(logs);
      expect(queued).toContain("waiting behind pid");
      rmSync(older);
      recordAdmittedRun(dir, process.ppid);
      yield* TestClock.adjust(100);
      const item = yield* Queue.take(logs);
      expect(item).toBe(
        "Memory Gate: waiting: 1 admitted run is still running, and this run measures alone",
      );
      const later = yield* passMemoryGate({ dir, deadline: 500 });
      expect(later).toBe(true);
      yield* TestClock.adjust(1000);
      const fiberResult = yield* Fiber.join(fiber);
      expect(Exit.isFailure(fiberResult)).toBe(true);
    }),
);

it.effect("starts a run that measures alone when no other run is running", () =>
  Effect.gen(function* () {
    pressure(1);
    rmSync(join(dir, "memory-running"), { recursive: true });
    const admitted = yield* passMemoryGate({
      alone: true,
      dir,
      deadline: 1000,
    });
    expect(admitted).toBe(true);
  }),
);

it.effect(
  "interrupting a waiting fiber removes its ticket before the next run",
  () =>
    Effect.gen(function* () {
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        passMemoryGate({
          dir,
          deadline: 1000,
          log: (message) => {
            Queue.offerUnsafe(logs, message);
          },
        }),
      );
      yield* Queue.take(logs);
      yield* Fiber.interrupt(fiber);
      pressure(1);
      const passMemoryGateResult = yield* passMemoryGate({
        dir,
        deadline: 1000,
      });
      expect(passMemoryGateResult).toBe(true);
    }),
);

it.effect(
  "interrupting a pressure probe aborts it and releases the start lock",
  () =>
    Effect.gen(function* () {
      const probes = yield* Queue.unbounded<void>();
      let aborted = false;
      probe.mockImplementation((_command, _args, options) => {
        options?.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        Queue.offerUnsafe(probes, undefined);
        return new ChildProcess();
      });
      const fiber = yield* Effect.forkChild(
        passMemoryGate({ dir, deadline: 1000 }),
      );
      yield* Queue.take(probes);
      yield* Fiber.interrupt(fiber);
      expect(aborted).toBe(true);
      pressure(1);
      const passMemoryGateResult = yield* passMemoryGate({
        dir,
        deadline: 1000,
      });
      expect(passMemoryGateResult).toBe(true);
    }),
);

it.effect(
  "reports a typed probe failure and releases admission resources",
  () =>
    Effect.gen(function* () {
      probe.mockImplementation((...args) => {
        const callback = args[3];
        queueMicrotask(() =>
          callback?.(
            Object.assign(new Error("probe failed"), { cmd: "sysctl" }),
            "",
            "",
          ),
        );
        return new ChildProcess();
      });
      const operation = yield* passMemoryGate({ dir, deadline: 1000 }).pipe(
        Effect.catchTag("MemoryGateIoError", (error) =>
          Effect.succeed(error.operation),
        ),
      );
      expect(operation).toBe("sysctl");
      pressure(1);
      const passMemoryGateResult = yield* passMemoryGate({
        dir,
        deadline: 1000,
      });
      expect(passMemoryGateResult).toBe(true);
    }),
);

const slots = (cpuSlots: number) =>
  writeFileSync(join(dir, "memory.json"), JSON.stringify({ cpuSlots }));
const marker = (pid: number) =>
  readFileSync(join(dir, "memory-running", String(pid)), "utf8");

it.effect(
  "admits a run while the CPU slots of the admitted runs and its own width fit in cpuSlots",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(10);
      recordAdmittedRun(dir, process.ppid, { width: 8 });
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({
            dir,
            width: 4,
            deadline: 1000,
            log: (message) => {
              Queue.offerUnsafe(logs, message);
            },
          }),
        ),
      );
      const waiting = yield* Queue.take(logs);
      expect(waiting).toBe(
        "Memory Gate: waiting: 8 of 10 CPU slots in use, and this run needs 4. The Admission Deadline is in 1 min.",
      );
      yield* TestClock.adjust(1000);
      const wide = yield* Fiber.join(fiber);
      expect(Exit.isFailure(wide)).toBe(true);
      const narrow = yield* passMemoryGate({ dir, width: 2, deadline: 2000 });
      expect(narrow).toBe(true);
      expect(marker(process.pid)).toBe("2");
    }),
);

it.effect(
  "starts a run wider than cpuSlots only when no other admitted run is running",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(10);
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({ dir, width: 12, deadline: 1000, log: () => {} }),
        ),
      );
      yield* TestClock.adjust(1000);
      const beside = yield* Fiber.join(fiber);
      expect(beside).toEqual(
        Exit.fail(
          new MemoryGateClosedError(
            "1 of 10 CPU slots in use, and this run needs 12",
          ),
        ),
      );
      rmSync(join(dir, "memory-running"), { recursive: true });
      const lone = yield* passMemoryGate({ dir, width: 12, deadline: 2000 });
      expect(lone).toBe(true);
    }),
);

it.effect("counts an empty marker of an older run as 1 CPU slot", () =>
  Effect.gen(function* () {
    pressure(1);
    slots(4);
    writeFileSync(join(dir, "memory-running", String(process.ppid)), "");
    const fiber = yield* Effect.forkChild(
      Effect.exit(
        passMemoryGate({ dir, width: 4, deadline: 1000, log: () => {} }),
      ),
    );
    yield* TestClock.adjust(1000);
    const full = yield* Fiber.join(fiber);
    expect(full).toEqual(
      Exit.fail(
        new MemoryGateClosedError(
          "1 of 4 CPU slots in use, and this run needs 4",
        ),
      ),
    );
    const fits = yield* passMemoryGate({ dir, width: 3, deadline: 2000 });
    expect(fits).toBe(true);
  }),
);

it.effect("records a run with the gate off as 1 CPU slot, with no wait", () =>
  Effect.gen(function* () {
    slots(1);
    const admitted = yield* passMemoryGate({
      dir,
      width: 8,
      deadline: 0,
      log: () => {},
    });
    expect(admitted).toBe(false);
    expect(marker(process.pid)).toBe("1");
  }).pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({ [MEMORY_GATE_ENV]: "off" }),
      ),
    ),
  ),
);

it.effect(
  "tries a ticket once at a time, keeps its place in the queue between tries, and gives its admission back when it leaves",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(4);
      recordAdmittedRun(dir, process.ppid, { width: 3 });
      const ticket = memoryGateTicket({ dir, width: 2, deadline: 3_600_000 });
      const full = { wait: "3 of 4 CPU slots in use, and this run needs 2" };
      const first = yield* ticket.tryOnce();
      expect(first).toEqual(full);
      const queue = join(dir, "memory-queue");
      const place = readdirSync(queue);
      expect(place).toHaveLength(1);
      yield* TestClock.adjust(BACKFILL_BOUND_MS);
      const second = yield* ticket.tryOnce();
      expect(second).toEqual(full);
      expect(readdirSync(queue)).toEqual(place);

      const later = memoryGateTicket({ dir, width: 2, deadline: 3_600_000 });
      const behind = yield* later.tryOnce();
      expect(behind).toHaveProperty("wait");
      expect(readdirSync(queue)).toHaveLength(2);
      later.leave();
      expect(readdirSync(queue)).toEqual(place);

      rmSync(join(dir, "memory-running", String(process.ppid)));
      const admitted = yield* ticket.tryOnce();
      expect(admitted).toEqual({ ownAdmission: true });
      expect(readdirSync(queue)).toEqual([]);
      expect(marker(process.pid)).toBe("2");
      ticket.leave();
      expect(existsSync(join(dir, "memory-running", String(process.pid)))).toBe(
        false,
      );
    }),
);

it.effect(
  "lets a ticket inside an admitted run through with no admission and no place in the queue",
  () =>
    Effect.gen(function* () {
      const ticket = memoryGateTicket({ dir, deadline: 1000 });
      const inside = yield* ticket.tryOnce();
      expect(inside).toEqual({ ownAdmission: false });
      expect(existsSync(join(dir, "memory-queue"))).toBe(false);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({ [MEMORY_GATE_ADMITTED_ENV]: "1" }),
        ),
      ),
    ),
);

const queueTicket = (
  seq: number,
  pid: number,
  { width, owner = OWNER }: { readonly width: number; readonly owner?: string },
) => {
  mkdirSync(join(dir, "memory-queue"), { recursive: true });
  writeFileSync(join(dir, "memory-queue.seq"), "30");
  const token = `ticket-${seq}`;
  const path = join(dir, "memory-queue", `${seq}-${token}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      token,
      pid,
      deadline: 3_600_000,
      width,
      queuedAt: 0,
      owner,
    }),
  );
  return path;
};

it.effect(
  "starts a later run that fits while the head waits for more CPU slots",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(10);
      recordAdmittedRun(dir, process.ppid, { width: 4, owner: OWNER });
      queueTicket(1, process.ppid, { width: 8 });
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({ dir, width: 2, deadline: 1000, log: () => {} }),
        ),
      );
      yield* TestClock.adjust(1000);
      const narrow = yield* Fiber.join(fiber);
      expect(narrow).toEqual(Exit.succeed(true));
    }),
);

it.effect(
  "lets no later run of its owner pass a head that has waited 2 minutes and reserves its slots",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(10);
      recordAdmittedRun(dir, process.ppid, { width: 4, owner: OWNER });
      queueTicket(1, process.ppid, { width: 8 });
      yield* TestClock.adjust(120_000);
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({
            dir,
            width: 2,
            deadline: 121_000,
            log: (message) => {
              Queue.offerUnsafe(logs, message);
            },
          }),
        ),
      );
      const waiting = yield* Queue.take(logs);
      expect(waiting).toBe(
        `Memory Gate: waiting: behind pid ${process.ppid}, which has waited 2 min, so it reserves its 8 CPU slots and only a run that fits beside them starts before it. The Admission Deadline is in 1 min.`,
      );
      yield* TestClock.adjust(1000);
      const narrow = yield* Fiber.join(fiber);
      expect(Exit.isFailure(narrow)).toBe(true);
    }),
);

it.effect("keeps FIFO order among the runs that pass a wider head", () =>
  Effect.gen(function* () {
    pressure(1);
    slots(10);
    recordAdmittedRun(dir, process.ppid, { width: 4, owner: OWNER });
    queueTicket(1, process.ppid, { width: 8 });
    const earlier = queueTicket(2, process.pid, { width: 2 });
    const logs = yield* Queue.unbounded<string>();
    const fiber = yield* Effect.forkChild(
      passMemoryGate({
        dir,
        width: 2,
        deadline: 1000,
        log: (message) => {
          Queue.offerUnsafe(logs, message);
        },
      }),
    );
    const waiting = yield* Queue.take(logs);
    expect(waiting).toContain(`behind pid ${process.pid} `);
    rmSync(earlier);
    yield* TestClock.adjust(100);
    const later = yield* Fiber.join(fiber);
    expect(later).toBe(true);
  }),
);

it.effect(
  "starts a run wider than cpuSlots after its bound, when the narrow runs have ended",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(10);
      const logs = yield* Queue.unbounded<string>();
      const wide = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({
            dir,
            width: 12,
            log: (message) => {
              Queue.offerUnsafe(logs, message);
            },
          }),
        ),
      );
      yield* Queue.take(logs);
      const early = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({ dir, width: 2, deadline: 100, log: () => {} }),
        ),
      );
      yield* TestClock.adjust(100);
      const earlyExit = yield* Fiber.join(early);
      expect(earlyExit).toEqual(Exit.succeed(true));
      yield* TestClock.adjust(120_000);
      const late = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({ dir, width: 2, deadline: 120_600, log: () => {} }),
        ),
      );
      yield* TestClock.adjust(500);
      const lateExit = yield* Fiber.join(late);
      expect(lateExit).toEqual(
        Exit.fail(
          new MemoryGateClosedError(
            `behind pid ${process.pid}, which has waited 2 min, so it reserves its 12 CPU slots and only a run that fits beside them starts before it`,
          ),
        ),
      );
      rmSync(join(dir, "memory-running"), { recursive: true });
      yield* TestClock.adjust(100);
      const wideExit = yield* Fiber.join(wide);
      expect(wideExit).toEqual(Exit.succeed(true));
    }),
);

it.effect(
  "reads the memory config again while it waits, and warns once about a problem",
  () =>
    Effect.gen(function* () {
      pressure(1);
      const config = (cpuSlots: number) =>
        writeFileSync(
          join(dir, "memory.json"),
          JSON.stringify({ cpuSlots, unknownKey: 1 }),
        );
      config(10);
      recordAdmittedRun(dir, process.ppid, { width: 8 });
      const logs: string[] = [];
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({
            dir,
            width: 4,
            deadline: 1000,
            log: (message) => logs.push(message),
          }),
        ),
      );
      for (let poll = 0; poll < 3; poll++) yield* TestClock.adjust(100);
      config(12);
      yield* TestClock.adjust(100);
      const admitted = yield* Fiber.join(fiber);
      expect(admitted).toEqual(Exit.succeed(true));
      expect(logs.filter((line) => line.includes("unknownKey"))).toHaveLength(
        1,
      );
    }),
);

it.effect(
  "starts the first run of another owner after at most one more run of an owner with 18 queued runs",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(16);
      recordAdmittedRun(dir, process.ppid, {
        width: 12,
        owner: "named:session-b",
      });
      const head = queueTicket(1, process.ppid, {
        width: 4,
        owner: "named:session-b",
      });
      for (let seq = 2; seq <= 18; seq++)
        queueTicket(seq, process.ppid, { width: 4, owner: "named:session-b" });
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        passMemoryGate({
          dir,
          width: 4,
          deadline: 1000,
          log: (message) => {
            Queue.offerUnsafe(logs, message);
          },
        }),
      );
      const waiting = yield* Queue.take(logs);
      expect(waiting).toContain(
        `waiting behind pid ${process.ppid} at the Memory Gate`,
      );
      rmSync(head);
      writeFileSync(
        join(dir, "memory-admitted.json"),
        JSON.stringify({ "named:session-b": 50 }),
      );
      yield* TestClock.adjust(100);
      const admitted = yield* Fiber.join(fiber);
      expect(admitted).toBe(true);
    }),
);

it.effect(
  "holds a run at ownerSlots while another owner waits, and starts it when none waits",
  () =>
    Effect.gen(function* () {
      pressure(1);
      writeFileSync(
        join(dir, "memory.json"),
        JSON.stringify({ cpuSlots: 16, ownerSlots: 4 }),
      );
      recordAdmittedRun(dir, process.ppid, { width: 4, owner: OWNER });
      const other = queueTicket(1, process.ppid, {
        width: 16,
        owner: "named:session-b",
      });
      const logs = yield* Queue.unbounded<string>();
      const fiber = yield* Effect.forkChild(
        passMemoryGate({
          dir,
          width: 2,
          deadline: 1000,
          log: (message) => {
            Queue.offerUnsafe(logs, message);
          },
        }),
      );
      const waiting = yield* Queue.take(logs);
      expect(waiting).toBe(
        "Memory Gate: waiting: its owner has 4 of 4 owner slots in use, this run needs 2, and a run of another owner waits. The Admission Deadline is in 1 min.",
      );
      rmSync(other);
      yield* TestClock.adjust(100);
      const admitted = yield* Fiber.join(fiber);
      expect(admitted).toBe(true);
      expect(marker(process.pid)).toBe("2");
      expect(
        readFileSync(join(dir, "memory-owners", String(process.pid)), "utf8"),
      ).toBe(OWNER);
    }),
);

it.effect(
  "starts the first run of another owner before the next run of an owner whose last run has ended",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(12);
      const first = yield* passMemoryGate({ dir, width: 8, log: () => {} });
      expect(first).toBe(true);
      queueTicket(1, process.ppid, { width: 8 });
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({ dir, width: 8, deadline: 1000, log: () => {} }),
        ).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({ [GATE_OWNER_ENV]: "session-b" }),
            ),
          ),
        ),
      );
      yield* TestClock.adjust(1000);
      const other = yield* Fiber.join(fiber);
      expect(other).toEqual(Exit.succeed(true));
    }),
);

it.effect(
  "reads a ticket without an owner, from an older gate, in arrival order, so a run that arrived first does not wait for it, also when its owner was admitted after that ticket arrived",
  () =>
    Effect.gen(function* () {
      pressure(1);
      slots(12);
      recordAdmittedRun(dir, process.ppid, { width: 4, owner: OWNER });
      writeFileSync(
        join(dir, "memory-admitted.json"),
        JSON.stringify({ [OWNER]: 10 }),
      );
      mkdirSync(join(dir, "memory-queue"), { recursive: true });
      writeFileSync(join(dir, "memory-queue.seq"), "30");
      writeFileSync(
        join(dir, "memory-queue", "40-older.json"),
        JSON.stringify({
          token: "older",
          pid: process.ppid,
          deadline: 3_600_000,
          width: 2,
          queuedAt: 0,
        }),
      );
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          passMemoryGate({ dir, width: 2, deadline: 1000, log: () => {} }),
        ),
      );
      yield* TestClock.adjust(1000);
      const first = yield* Fiber.join(fiber);
      expect(first).toEqual(Exit.succeed(true));
    }),
);
