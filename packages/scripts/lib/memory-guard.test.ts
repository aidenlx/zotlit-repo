import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  endRun,
  finishEndedRuns,
  GUARD_KILL_AFTER_MS,
  GUARD_SPACING_MS,
  guardMessage,
  processTree,
  runToEnd,
} from "@zotlit/config/memory-guard";

const children: ReturnType<typeof spawn>[] = [];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memory-guard-"));
});
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

async function admitted(
  startedSeconds: number,
  body = "setInterval(() => {}, 1000)",
) {
  const child = spawn(
    process.execPath,
    ["-e", `${body}; process.send?.("ready")`],
    { stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
  children.push(child);
  await once(child, "message");
  mkdirSync(join(dir, "memory-running"), { recursive: true });
  const marker = join(dir, "memory-running", String(child.pid));
  writeFileSync(marker, "");
  utimesSync(marker, startedSeconds, startedSeconds);
  return child;
}

it("ends the newest admitted run first, and the next one only after the spacing", async () => {
  const older = await admitted(1000);
  const newer = await admitted(2000);
  const now = Temporal.Now.instant().epochMilliseconds;
  expect(runToEnd(dir, now)?.pid).toBe(newer.pid);
  endRun(dir, newer.pid!, {
    reason: "memory is critical",
    atMs: now,
    pids: [newer.pid!],
  });
  expect((await once(newer, "exit"))[1]).toBe("SIGTERM");
  expect(guardMessage(dir, newer.pid!)).toContain("memory is critical");
  expect(guardMessage(dir, older.pid!)).toBeUndefined();
  expect(runToEnd(dir, now + GUARD_SPACING_MS - 1)).toBeUndefined();
  expect(runToEnd(dir, now + GUARD_SPACING_MS)?.pid).toBe(older.pid);
});

it("kills a run that is still running after SIGTERM", async () => {
  const stubborn = await admitted(
    1000,
    'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)',
  );
  const now = Temporal.Now.instant().epochMilliseconds;
  endRun(dir, stubborn.pid!, {
    reason: "memory is critical",
    atMs: now,
    pids: [stubborn.pid!],
  });
  expect(finishEndedRuns(dir, now + GUARD_KILL_AFTER_MS - 1)).toEqual([]);
  expect(finishEndedRuns(dir, now + GUARD_KILL_AFTER_MS)).toEqual([
    stubborn.pid,
  ]);
  expect((await once(stubborn, "exit"))[1]).toBe("SIGKILL");
});

it("finds each descendant of a run", () => {
  expect(
    processTree(
      "  1     0\n 10     1\n 11    10\n 12    11\n 13    10\n 20     1\n",
      10,
    ),
  ).toEqual([10, 11, 13, 12]);
});
