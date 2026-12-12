import type { DesktopSlot, DesktopSlotOptions } from "#desktop-slot";
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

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

/** A held slot and the device that its holder started in it. */
export interface SlotHold<T extends AsyncDisposable> {
  /** The started device, or undefined with no start. It rejects when the start fails or end() comes first. */
  readonly started: Promise<T | undefined>;
  /** Ends the start or stops the device, waits until it is gone, and then releases the slot. Each call gets the same promise. */
  end(): Promise<void>;
}

/** Starts a device in a held slot, so that the slot is free only after the device has stopped. */
export function holdInSlot<T extends AsyncDisposable>(
  slot: Pick<DesktopSlot, "release">,
  start?: (signal: AbortSignal) => Promise<T>,
): SlotHold<T> {
  const abort = new AbortController();
  const started = start ? start(abort.signal) : Promise.resolve(undefined);
  let ended: Promise<void> | undefined;
  return {
    started,
    end: () =>
      (ended ??= (async () => {
        abort.abort();
        try {
          await (await started.catch(() => undefined))?.[Symbol.asyncDispose]();
        } finally {
          slot.release();
        }
      })()),
  };
}

export async function runHeld({
  command,
  slotName,
  outputRenews = false,
  acquire,
  start,
}: {
  command: readonly string[];
  slotName: string;
  outputRenews?: boolean;
  acquire: (
    hold: Required<
      Pick<DesktopSlotOptions, "command" | "signals" | "onLeaseEnd">
    >,
  ) => Promise<DesktopSlot>;
  /** Starts a device after the slot is held; the hold stops it before the slot is released. */
  start?: (signal: AbortSignal) => Promise<AsyncDisposable>;
}): Promise<void> {
  const posix = process.platform !== "win32";
  let leaseOver = false;
  let child: ChildProcess | undefined;
  let hold: SlotHold<AsyncDisposable> | undefined;
  let ending = false;
  function signalGroup(signal: NodeJS.Signals) {
    try {
      if (posix && child?.pid !== undefined) process.kill(-child.pid, signal);
      else child?.kill(signal);
    } catch {
      // The group is gone.
    }
  }
  function endWith(code: number) {
    if (ending) return;
    ending = true;
    void (hold?.end() ?? Promise.resolve()).finally(() => process.exit(code));
  }
  for (const signal of SIGNALS) {
    process.on(signal, () => {
      const ended =
        signal === "SIGTERM"
          ? guardMessage(desktopStateDir(), process.pid)
          : undefined;
      if (ended) {
        console.error(ended);
        signalGroup(signal);
        return endWith(EXIT_ADMISSION_BLOCKED);
      }
      if (child) signalGroup(signal);
      else endWith(128 + constants.signals[signal]);
    });
  }
  const own = new Set(process.listeners("SIGTERM"));
  const slot = await acquire({
    command: command.join(" "),
    signals: false,
    onLeaseEnd: (owner) => {
      leaseOver = true;
      console.error(
        `${slotName}: ${describeLeaseEnd(owner, Temporal.Now.instant().epochMilliseconds)}; ending the command's process group (exit ${EXIT_LEASE_ENDED}).`,
      );
      if (!child) return endWith(EXIT_LEASE_ENDED);
      signalGroup("SIGTERM");
      setTimeout(() => signalGroup("SIGKILL"), KILL_AFTER_MS).unref();
    },
  });
  // The Memory Gate's own SIGTERM listener exits at once on an end by the Memory Guard; this run stops its device and releases the slot first.
  for (const listener of process.listeners("SIGTERM"))
    if (!own.has(listener)) process.off("SIGTERM", listener);
  hold = holdInSlot(slot, start);
  try {
    await hold.started;
  } catch (error) {
    if (ending) return;
    console.error(`${slotName}: ${(error as Error).message}`);
    return endWith(1);
  }
  if (ending) return;

  child = spawn(command[0]!, command.slice(1), {
    stdio: outputRenews ? ["inherit", "pipe", "pipe"] : "inherit",
    detached: posix,
  });
  const running = child;
  const renew = throttledProgress((what) => slot.progress(what));
  running.stdout?.on("data", () => renew("output")).pipe(process.stdout);
  running.stderr?.on("data", () => renew("output")).pipe(process.stderr);
  running.on("error", (error) => {
    console.error(error.message);
    endWith(127);
  });
  running.on("exit", (code, signal) => {
    void (async () => {
      if (leaseOver) {
        const until = Temporal.Now.instant().add({
          milliseconds: KILL_AFTER_MS,
        });
        while (
          posix &&
          groupAlive(running.pid!) &&
          Temporal.Instant.compare(Temporal.Now.instant(), until) < 0
        ) {
          await delay(100);
        }
        signalGroup("SIGKILL");
      }
      endWith(runExitCode({ code, signal, leaseOver }));
    })();
  });
  if (posix && running.pid !== undefined) {
    await recordDesktopSlotGroup(slot.owner.token, running.pid, {
      dir: slot.dir,
    });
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
