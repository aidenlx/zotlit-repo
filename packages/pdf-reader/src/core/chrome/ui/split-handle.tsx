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
import { clientFrame } from "#/core/viewer/client-frame.ts";

export function SidebarHandle(props: {
  readonly width: number;
  readonly docked: boolean;
  readonly onWidthChange: (width: number | null) => void;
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
      className="zpr:absolute zpr:inset-y-0 zpr:-end-1 zpr:z-10 zpr:w-2 zpr:cursor-col-resize zpr:touch-none zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent zpr:finger:-end-8 zpr:finger:w-11"
      value={props.width}
      min={MIN_LIST_PX}
      step={16}
      doublePressValue={firstListWidth(host.platform.touchScreen)}
      measure={(handle) => {
        const pane = handle.closest<HTMLElement>("[data-zpr-part='content']")!;
        const {
          bounds: { left, right },
          scale,
        } = clientFrame(pane);
        const rtl = getComputedStyle(handle).direction === "rtl";
        return {
          zeroX: rtl ? right : left,
          scale,
          max: maxListWidth(pane.clientWidth, props.docked),
        };
      }}
      onValueChange={props.onWidthChange}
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
