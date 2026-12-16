import { useCallback, useSyncExternalStore } from "react";

/**
 * The mark of the PDFs of an item on this device in a list. `kind` names the
 * state for a test hook, `progress` is a short count beside the icon, and
 * `detail` the reason of a stopped download.
 */
export interface DeviceMark {
  readonly kind: "opening" | "downloading" | "downloaded" | "kept" | "stopped";
  readonly icon: string;
  readonly label: string;
  readonly progress: string | null;
  readonly detail: string | null;
}

export interface OnDeviceFiles {
  get(itemKey: string): DeviceMark | null;
  subscribe(itemKey: string, listener: () => void): () => void;
}

const unsubscribed = () => {};

export function useOnDevice(
  files: OnDeviceFiles | undefined,
  itemKey: string,
): DeviceMark | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      files?.subscribe(itemKey, listener) ?? unsubscribed,
    [files, itemKey],
  );
  return useSyncExternalStore(subscribe, () => files?.get(itemKey) ?? null);
}
