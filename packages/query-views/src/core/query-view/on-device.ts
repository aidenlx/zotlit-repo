import { useCallback, useSyncExternalStore } from "react";

import * as m from "@zotlit/plugin-messages/messages.ts";

export type OnDevice =
  | {
      readonly kind: "opening";
      readonly received: number;
      readonly total: number | null;
    }
  | { readonly kind: "fetching"; readonly percent: number | null }
  | { readonly kind: "kept" }
  | { readonly kind: "failed"; readonly reason: string };

export interface OnDeviceFiles {
  get(itemKey: string): OnDevice | null;
  subscribe(itemKey: string, listener: () => void): () => void;
}

export interface OnDeviceLook {
  readonly icon: string;
  readonly label: string;
  readonly progress: string | null;
}

const MEGABYTE = 1_000_000;

function bytesText(bytes: number): string {
  return bytes < MEGABYTE
    ? `${Math.max(1, Math.round(bytes / 1000)).toString()} KB`
    : `${(bytes / MEGABYTE).toFixed(1)} MB`;
}

export function openingProgress({
  received,
  total,
}: Extract<OnDevice, { readonly kind: "opening" }>): string | null {
  if (total !== null && total > 0)
    return `${Math.floor((received / total) * 100).toString()}%`;
  return received > 0 ? bytesText(received) : null;
}

export function onDeviceLook(state: OnDevice): OnDeviceLook {
  switch (state.kind) {
    case "opening": {
      const progress = openingProgress(state);
      return {
        icon: "arrow-down-to-line",
        label:
          progress === null
            ? m.open_mark_opening()
            : m.open_mark_opening_progress({ progress }),
        progress,
      };
    }
    case "fetching":
      return {
        icon: "arrow-down-to-line",
        label:
          state.percent === null
            ? m.keep_notice_downloading()
            : m.keep_mark_downloading({ percent: state.percent }),
        progress: null,
      };
    case "kept":
      return {
        icon: "circle-check",
        label: m.keep_mark_kept(),
        progress: null,
      };
    case "failed":
      return {
        icon: "circle-alert",
        label: m.keep_mark_stopped(),
        progress: null,
      };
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
