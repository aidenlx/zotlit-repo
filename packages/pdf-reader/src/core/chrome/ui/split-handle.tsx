/** @jsxImportSource preact */
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";

import { SplitHandle } from "@zotlit/ui/split-handle.ts";

import { useChrome } from "#/core/chrome/model.ts";
import {
  firstListWidth,
  maxListWidth,
  MIN_LIST_PX,
} from "#/core/shell/dock-place.ts";

export function SidebarHandle(props: {
  readonly width: number;
  readonly docked: boolean;
  /** `null`: the pull was taken back. */
  readonly onPull: (width: number | null) => void;
  readonly onResized: (width: number) => void;
}): JSX.Element {
  const { host, actions } = useChrome();
  const stopEscapeRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopEscapeRef.current?.(), []);
  return (
    <SplitHandle
      data-zpr-part="sidebar-resizer"
      data-ignore-swipe="true"
      aria-label={host.t("pdf_reader_resize_sidebar")}
      className="zpr:absolute zpr:inset-y-0 zpr:-end-1 zpr:w-2 zpr:cursor-col-resize zpr:touch-none zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent zpr:finger:-end-3 zpr:finger:w-6"
      value={props.width}
      min={MIN_LIST_PX}
      step={16}
      first={firstListWidth(host.platform.touchScreen)}
      measure={(handle) => {
        const pane = handle.closest("[data-zpr-part='content']")!;
        const { left, right } = pane.getBoundingClientRect();
        const rtl = getComputedStyle(handle).direction === "rtl";
        return {
          zeroX: rtl ? right : left,
          max: maxListWidth(pane.clientWidth, props.docked),
        };
      }}
      onValueChange={props.onPull}
      onValueCommitted={props.onResized}
      onPull={(takeBack) => {
        stopEscapeRef.current?.();
        stopEscapeRef.current =
          takeBack &&
          actions.onEscape(() => {
            takeBack();
            return true;
          });
      }}
    />
  );
}
