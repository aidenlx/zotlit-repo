import type { DesktopSlot, DesktopSlotOptions } from "#desktop-slot";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import {
  describeLeaseEnd,
  EXIT_LEASE_ENDED,
  KILL_AFTER_MS,
  recordDesktopSlotGroup,
  runExitCode,
  throttledProgress,
} from "#desktop-slot";
import { isErrnoException } from "#errno";

export async function runHeld({
  command,
  slotName,
  outputRenews = false,
  acquire,
}: {
  command: readonly string[];
  slotName: string;
  outputRenews?: boolean;
  acquire: (
    hold: Required<
      Pick<DesktopSlotOptions, "command" | "signals" | "onLeaseEnd">
    >,
  ) => Promise<DesktopSlot>;
}): Promise<void> {
  let leaseOver = false;
  const slot = await acquire({
    command: command.join(" "),
    signals: false,
    onLeaseEnd: (owner) => {
      leaseOver = true;
      console.error(
        `${slotName}: ${describeLeaseEnd(owner, Temporal.Now.instant().epochMilliseconds)}; ending the command's process group (exit ${EXIT_LEASE_ENDED}).`,
      );
      signalGroup("SIGTERM");
      setTimeout(() => signalGroup("SIGKILL"), KILL_AFTER_MS).unref();
    },
  });

  const posix = process.platform !== "win32";
  const child = spawn(command[0]!, command.slice(1), {
    stdio: outputRenews ? ["inherit", "pipe", "pipe"] : "inherit",
    detached: posix,
  });
  const renew = throttledProgress((what) => slot.progress(what));
  child.stdout?.on("data", () => renew("output")).pipe(process.stdout);
  child.stderr?.on("data", () => renew("output")).pipe(process.stderr);
  function signalGroup(signal: NodeJS.Signals) {
    try {
      if (posix && child.pid !== undefined) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // The group is gone.
    }
  }
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => signalGroup(signal));
  }
  child.on("error", (error) => {
    console.error(error.message);
    slot.release();
    process.exit(127);
  });
  child.on("exit", (code, signal) => {
    void (async () => {
      if (leaseOver) {
        const until = Temporal.Now.instant().add({
          milliseconds: KILL_AFTER_MS,
        });
        while (
          posix &&
          groupAlive(child.pid!) &&
          Temporal.Instant.compare(Temporal.Now.instant(), until) < 0
        ) {
          await delay(100);
        }
        signalGroup("SIGKILL");
      }
      slot.release();
      process.exit(runExitCode({ code, signal, leaseOver }));
    })();
  });
  if (posix && child.pid !== undefined) {
    await recordDesktopSlotGroup(slot.owner.token, child.pid, {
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
