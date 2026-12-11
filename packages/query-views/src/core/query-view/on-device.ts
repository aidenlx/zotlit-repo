import { useCallback, useSyncExternalStore } from "react";

import * as m from "@zotlit/plugin-messages/messages.ts";

export type OnDevice =
  | { readonly kind: "fetching"; readonly percent: number }
  | { readonly kind: "kept" }
  | { readonly kind: "failed"; readonly reason: string };

export interface OnDeviceFiles {
  get(itemKey: string): OnDevice | null;
  subscribe(itemKey: string, listener: () => void): () => void;
}

export interface OnDeviceLook {
  readonly icon: string;
  readonly label: string;
}

export function onDeviceLook(state: OnDevice): OnDeviceLook {
  switch (state.kind) {
    case "fetching":
      return {
        icon: "arrow-down-to-line",
        label: m.keep_mark_downloading({ percent: state.percent }),
      };
    case "kept":
      return { icon: "circle-check", label: m.keep_mark_kept() };
    case "failed":
      return { icon: "circle-alert", label: m.keep_mark_stopped() };
  }
}

const unsubscribed = () => {};

export function useOnDevice(
  files: OnDeviceFiles | undefined,
  itemKey: string,
): OnDevice | null {
  const subscribe = useCallback(
    (listener: () => void) =>
      files?.subscribe(itemKey, listener) ?? unsubscribed,
    [files, itemKey],
  );
  return useSyncExternalStore(subscribe, () => files?.get(itemKey) ?? null);
}
