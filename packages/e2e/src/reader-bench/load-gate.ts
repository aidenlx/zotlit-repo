import type { DeviceChoice } from "./plan.ts";
import { ANY_IOS, DEVICES } from "./plan.ts";

import { BUSY_LOAD_LIMIT, busyReason } from "#startup-record.ts";

export interface LoadGate {
  readonly givesNoVerdict: boolean;
  refusal(load: number): string | undefined;
}

export function loadGateOf({
  device,
  maxLoad,
}: {
  readonly device: DeviceChoice;
  readonly maxLoad: number;
}): LoadGate | undefined {
  if (device === ANY_IOS || !DEVICES[device].onThisMac) return undefined;
  return {
    givesNoVerdict: maxLoad > BUSY_LOAD_LIMIT,
    refusal(load) {
      const reason = busyReason(load, maxLoad);
      return reason && `${reason} A phone or iPad run starts at any load.`;
    },
  };
}
