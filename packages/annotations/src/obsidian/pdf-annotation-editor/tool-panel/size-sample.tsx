import type { SizedTool } from "#obsidian/pdf-annotation-editor/tools.ts";
import type { CSSProperties } from "react";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { samplePlace } from "./sample-place.ts";

import { darken } from "#obsidian/pdf-annotation-editor/render.ts";

export function SizeSample(props: {
  readonly tool: SizedTool;
  readonly color: string;
  readonly pixels: number;
  readonly panel: HTMLElement;
  readonly pane: HTMLElement;
}) {
  const { tool, color, pixels, panel, pane } = props;
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = element.current!;
    const { left, top } = samplePlace({
      panel: panel.getBoundingClientRect(),
      pane: pane.getBoundingClientRect(),
      width: own.offsetWidth,
      height: own.offsetHeight,
    });
    own.setCssProps({ left: `${left}px`, top: `${top}px` });
  }, [panel, pane, tool, pixels]);
  const look = {
    "--zt-sample-color": darken(color),
    "--zt-sample-size": `${pixels}px`,
  } as CSSProperties;
  return createPortal(
    <div
      ref={element}
      aria-hidden="true"
      data-tool={tool}
      style={look}
      className="zt-size-sample"
    >
      {tool === "text" ? <span>Aa</span> : <span />}
    </div>,
    panel.ownerDocument.body,
  );
}
