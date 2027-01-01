import type {
  DesktopSlot,
  DesktopSlotOptions,
  HoldOutcome,
} from "#desktop-slot";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { ENDS_RUN_ON_GUARD_NOTE } from "@zotlit/config/memory-gate";
import { guardMessage } from "@zotlit/config/memory-guard";
import {
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
} from "@zotlit/config/memory-host";

import {
  describeLeaseEnd,
  EXIT_LEASE_ENDED,
  KILL_AFTER_MS,
  recordDesktopSlotGroup,
  runExitCode,
  throttledProgress,
} from "#desktop-slot";
import { isErrnoException } from "#errno";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export interface SlotHold<T extends AsyncDisposable> {
  /** The started device, or undefined when nothing starts. It rejects when the start fails or end() comes first. */
  readonly started: Promise<T | undefined>;
  /** Ends the start or stops the device, waits until it is gone and `until` and then `settle` have settled, and then releases the slot. Each call gets the same promise. The slot records the outcome of the first call, by default that the hold gave the device back. */
  end(options?: {
    until?: Promise<unknown>;
    outcome?: HoldOutcome;
  }): Promise<void>;
}

/** Starts a device in a held slot, so that the slot is free only after the device has stopped and `settle` has run. */
export function holdInSlot<T extends AsyncDisposable>(
  slot: Pick<DesktopSlot, "release" | "commandStarts" | "commandEnded">,
  start?: (signal: AbortSignal) => Promise<T | undefined>,
  settle?: () => Promise<void>,
): SlotHold<T> {
  const abort = new AbortController();
  const started = (async () => {
    const device = await start?.(abort.signal);
    if (!abort.signal.aborted) slot.commandStarts();
    return device;
  })();
  let ended: Promise<void> | undefined;
  return {
    started,
    end: ({ until, outcome } = {}) =>
      (ended ??= (async () => {
        slot.commandEnded(outcome ?? { kind: "released" });
        abort.abort();
        try {
          await Promise.all([
            started.then(
              (device) => device?.[Symbol.asyncDispose](),
              () => undefined,
            ),
            Promise.resolve(until).then(settle),
          ]);
        } finally {
          slot.release();
        }
      })()),
  };
}

/**
 * On SIGTERM, SIGINT and SIGHUP, `end` stops the device and releases the
 * slot before the listeners that were there before (Vitest's, the Memory
 * Gate's) get the signal. With no such listener, the process exits with 128
 * plus the signal number; after an end by the Memory Guard, with 75.
 */
export function endOnSignals(
  end: (signal: NodeJS.Signals) => Promise<void>,
): () => void {
  const before = SIGNALS.map((signal) => ({
    signal,
    listeners: process.rawListeners(signal),
  }));
  for (const signal of SIGNALS) process.removeAllListeners(signal);
  const listener = Object.assign(
    (signal: NodeJS.Signals) => {
      void end(signal).finally(() => {
        const next =
          before.find((each) => each.signal === signal)?.listeners ?? [];
        if (next.length === 0 || guardMessage(desktopStateDir(), process.pid))
          exitHold(128 + constants.signals[signal]);
        for (const each of next)
          Reflect.apply(each, process, [signal, constants.signals[signal]]);
      });
    },
    { [ENDS_RUN_ON_GUARD_NOTE]: true },
  );
  for (const signal of SIGNALS) process.on(signal, listener);
  return () => {
    for (const { signal, listeners } of before) {
      process.off(signal, listener);
      for (const each of listeners) process.on(signal, each);
    }
  };
}

/** Exits with the code, or with 75 and the reason when the Memory Guard ended this run. */
export function exitHold(code: number): never {
  const ended = guardMessage(desktopStateDir(), process.pid);
  if (ended) console.error(ended);
  return process.exit(exitCodeOf(code));
}

function exitCodeOf(code: number): number {
  return guardMessage(desktopStateDir(), process.pid)
    ? EXIT_ADMISSION_BLOCKED
    : code;
}

export function signalOutcome(signal: NodeJS.Signals): HoldOutcome {
  return {
    kind: "exit",
    code: exitCodeOf(runExitCode({ code: null, signal })),
  };
}

export async function runHeld({
  command,
  slotName,
  outputRenews = false,
  acquire,
  start,
  settle,
}: {
  command: readonly string[];
  slotName: string;
  outputRenews?: boolean;
  acquire: (
    hold: Required<
      Pick<DesktopSlotOptions, "command" | "signals" | "onLeaseEnd">
    >,
  ) => Promise<DesktopSlot>;
  /** Starts a device after the slot is held, or gives undefined for a slot whose device runs already; the hold stops what it started before the slot is released. A command inside the hold of another run uses that run's device. */
  start?: (
    signal: AbortSignal,
    slot: DesktopSlot,
  ) => Promise<AsyncDisposable | undefined>;
  /** Runs after the command's process group is gone and before the slot is free, by each end: the command's exit, the end of the Lease, a signal. A command inside the hold of another run leaves it to that run. */
  settle?: (slot: DesktopSlot) => Promise<void>;
}): Promise<void> {
  const posix = process.platform !== "win32";
  let child: ChildProcess | undefined;
  let hold: SlotHold<AsyncDisposable> | undefined;
  let ending: Promise<void> | undefined;
  function signalGroup(signal: NodeJS.Signals) {
    try {
      if (posix && child?.pid !== undefined) process.kill(-child.pid, signal);
      else child?.kill(signal);
    } catch {
      // The group is gone.
    }
  }
  async function groupGone() {
    const pgid = child?.pid;
    if (pgid === undefined) return;
    const until = performance.now() + KILL_AFTER_MS;
    while (posix && groupAlive(pgid) && performance.now() < until)
      await delay(100);
    signalGroup("SIGKILL");
  }
  function endGroupThenHold(
    outcome: HoldOutcome,
    signal: NodeJS.Signals = "SIGTERM",
  ): Promise<void> {
    return (ending ??= (async () => {
      signalGroup(signal);
      const until = groupGone();
      await (hold ? hold.end({ until, outcome }) : until);
    })());
  }
  function endWith(
    code: number,
    outcome: HoldOutcome = { kind: "exit", code },
  ) {
    void endGroupThenHold(outcome).finally(() => exitHold(code));
  }
  endOnSignals((signal) => endGroupThenHold(signalOutcome(signal), signal));
  const slot = await acquire({
    command: command.join(" "),
    signals: false,
    onLeaseEnd: (owner) => {
      console.error(
        `${slotName}: ${describeLeaseEnd(owner, Temporal.Now.instant().epochMilliseconds)}; ending the command's process group (exit ${EXIT_LEASE_ENDED}).`,
      );
      endWith(EXIT_LEASE_ENDED, { kind: "lease-ended" });
    },
  });
  if (ending !== undefined) return;
  hold = slot.reused
    ? holdInSlot(slot)
    : holdInSlot(
        slot,
        start && ((signal) => start(signal, slot)),
        settle && (() => settle(slot)),
      );
  try {
    await hold.started;
  } catch (error) {
    if (ending !== undefined) return;
    console.error(`${slotName}: ${(error as Error).message}`);
    return endWith(1);
  }
  if (ending !== undefined) return;

  try {
    child = spawn(command[0]!, command.slice(1), {
      stdio: outputRenews ? ["inherit", "pipe", "pipe"] : "inherit",
      detached: posix,
    });
    const renew = throttledProgress((what) => slot.progress(what));
    child.stdout?.on("data", () => renew("output")).pipe(process.stdout);
    child.stderr?.on("data", () => renew("output")).pipe(process.stderr);
    child.on("error", (error) => {
      console.error(error.message);
      endWith(127);
    });
    child.on("exit", (code, signal) => {
      endWith(runExitCode({ code, signal }));
    });
    if (posix && child.pid !== undefined) {
      await recordDesktopSlotGroup(slot.owner.token, child.pid, {
        dir: slot.dir,
      });
    }
  } catch (error) {
    console.error(`${slotName}: ${(error as Error).message}`);
    endWith(1);
  }
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return isErrnoException(error, "EPERM");
  }
}
