import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";

import {
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  MemoryGateClosedError,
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
