/** @jsxImportSource preact */
import type { JSX } from "preact";

import type { SplitMeasure } from "@zotlit/ui/split-handle.ts";
import { SplitHandle } from "@zotlit/ui/split-handle.ts";

import { useChrome } from "#/core/chrome/model.ts";
import { MIN_SIDEBAR_WIDTH } from "#/core/persist/settings.ts";

function measureContent(handle: HTMLElement): SplitMeasure {
  const content = handle.closest("[data-zpr-part='content']")!;
  return {
    zeroX: content.getBoundingClientRect().left,
    max: content.clientWidth / 2,
  };
}

export function SidebarHandle(props: {
  readonly width: number;
  readonly onDrag: (width: number) => void;
  readonly onResized: (width: number) => void;
}): JSX.Element {
  const { host } = useChrome();
  return (
    <SplitHandle
      data-zpr-part="sidebar-resizer"
      aria-label={host.t("pdf_reader_resize_sidebar")}
      className="zpr:absolute zpr:inset-y-0 zpr:-end-1 zpr:w-2 zpr:cursor-col-resize zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent"
      value={props.width}
      min={MIN_SIDEBAR_WIDTH}
      step={16}
      measure={measureContent}
      onValueChange={props.onDrag}
      onValueCommitted={props.onResized}
    />
  );
}
