import {
  DesktopSlotBlockedError,
  EXIT_ADMISSION_BLOCKED,
  EXIT_LEASE_ENDED,
  describeLeaseEnd,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";
import type {
  DesktopSlot,
  DesktopSlotOptions,
  HoldOutcome,
} from "@zotlit/scripts/desktop-slot";
import { DEVICE_SLOT_ENV } from "@zotlit/scripts/device-slot";
import type { SlotHold } from "@zotlit/scripts/slot-run";
import {
  endOnSignals,
  exitHold,
  holdInSlot,
  signalOutcome,
} from "@zotlit/scripts/slot-run";

/**
 * Takes the slot of a virtual device and starts the device in it. The slot is
 * released only after the device has stopped: at the end, at the end of the
 * Lease, on SIGTERM, SIGINT and SIGHUP, and at an end by the Memory Guard.
 */
export async function holdDevice<T extends AsyncDisposable>({
  command,
  device,
  slotName,
  acquire,
  start,
}: {
  command: string;
  device: "emulator" | "simulator";
  slotName: string;
  acquire: (options: DesktopSlotOptions) => Promise<DesktopSlot>;
  start: (signal: AbortSignal) => Promise<T>;
}) {
  let hold: SlotHold<T> | undefined;
  let ending = false;
  const end = async (outcome: HoldOutcome) => {
    ending = true;
    await hold?.end({ outcome });
  };
  const offSignals = endOnSignals((signal) => end(signalOutcome(signal)));
  const slot = await acquire({
    command,
    silenceMs: SILENCE_LIMIT_MS.e2e,
    signals: false,
    onLeaseEnd: (owner) => {
      console.error(
        `${slotName}: ${describeLeaseEnd(owner, Temporal.Now.instant().epochMilliseconds)}. Ending this run with exit ${EXIT_LEASE_ENDED}.`,
      );
      void end({ kind: "lease-ended" }).finally(() =>
        exitHold(EXIT_LEASE_ENDED),
      );
    },
  }).catch((error: unknown) => {
    offSignals();
    if (!(error instanceof DesktopSlotBlockedError)) throw error;
    console.error(error.message);
    return process.exit(EXIT_ADMISSION_BLOCKED);
  });
  if (slot.reused) {
    slot.release();
    offSignals();
    throw new Error(
      `This run inherited ${DEVICE_SLOT_ENV}=${slot.owner.token}, a hold of the ${slotName} by pid ${slot.owner.pid} (${slot.owner.command}), and its ${device} is that holder's. Run ${command} outside that hold: it waits in the queue of the slot and starts its own ${device}.`,
    );
  }
  const held = holdInSlot(slot, start);
  hold = held;
  const untilTheEndExits = new Promise<never>(() => undefined);
  return {
    started: held.started.catch((error: unknown) => {
      if (!ending) throw error;
      return untilTheEndExits;
    }),
    end: async () => {
      await held.end();
      offSignals();
    },
  };
}
