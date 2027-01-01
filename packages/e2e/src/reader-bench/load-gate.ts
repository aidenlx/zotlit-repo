import type { DeviceName } from "./plan.ts";
import { DEVICES } from "./plan.ts";

import { BUSY_LOAD_LIMIT, busyReason } from "#startup-record.ts";

export interface LoadGate {
  readonly givesNoVerdict: boolean;
  refusal(load: number): string | undefined;
}

export function loadGateOf({
  device,
  maxLoad,
}: {
  readonly device: DeviceName;
  readonly maxLoad: number;
}): LoadGate | undefined {
  if (!DEVICES[device].onThisMac) return undefined;
  return {
    givesNoVerdict: maxLoad > BUSY_LOAD_LIMIT,
    refusal(load) {
      const reason = busyReason(load, maxLoad);
      return reason && `${reason} A phone or iPad run starts at any load.`;
    },
  };
}
