/** @jsxImportSource preact */
import type { Edge } from "#/core/shell/edge.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { ExtensionContent } from "./extension-content.tsx";
import { besideBar } from "./panel-place.ts";
import { headId, openPopover, PanelHead } from "./panel.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isSameTool } from "#/core/shell/removal.ts";
import { offeredTools } from "#/core/shell/tools.ts";

const PART = "tool-panel";
const HELD_TOOL = "[data-tool][aria-pressed='true']";

function useHeldTool() {
  const { contributed, hand } = useChrome();
  const inHand = useAtomValue(hand);
  const offered = offeredTools(useAtomValue(contributed));
  const held = offered.find(({ key }) => isSameTool(key, inHand));
  return held?.tool.options
    ? { name: held.tool.name, options: held.tool.options }
    : null;
}

export function useToolPopover(
  barRef: RefObject<HTMLElement | null>,
  side: Edge,
): void {
  const model = useChrome();
  const { tool, front } = useAtomValue(model.shell);
  const held = useHeldTool();
  const isOpen = tool === "panel" && front;
  const { name = null, options = null } = held ?? {};
  useLayoutEffect(() => {
    if (!isOpen || name === null || options === null) return;
    const bar = barRef.current!;
    const pane = bar.closest("[data-zpr-part='root']")!;
    const popover = openPopover(model, {
      owner: bar.querySelector<HTMLElement>(HELD_TOOL)!,
      part: PART,
      label: name,
      place: besideBar(side, {
        bar: () => bar.getBoundingClientRect(),
        pane: () => pane.getBoundingClientRect(),
      }),
      focusPaperAfter: "outside",
      holds: (element) => bar.contains(element),
      content: (
        <ExtensionContent content={options} form="wide" part="tool-options" />
      ),
    });
    return () => popover[Symbol.dispose]();
  }, [isOpen, model, name, options, side, barRef]);
}

export function ToolPanelAbove(): JSX.Element | null {
  const { actions } = useChrome();
  const held = useHeldTool();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = ref.current!;
    const bar = panel.closest("[data-zpr-part='bar']")!;
    panel.focus({ preventScroll: true });
    return () => {
      if (!panel.contains(panel.ownerDocument.activeElement)) return;
      const tool = bar.querySelector<HTMLElement>(HELD_TOOL);
      if (tool) tool.focus({ preventScroll: true });
      else actions.focusPaper();
    };
  }, [actions]);
  return (
    <div
      ref={ref}
      role="dialog"
      tabIndex={-1}
      aria-labelledby={headId(PART)}
      data-zpr-part={PART}
      data-ignore-swipe="true"
      className="zpr:flex zpr:min-h-0 zpr:flex-col zpr:overflow-y-auto zpr:outline-none"
    >
      {held && (
        <>
          <PanelHead id={headId(PART)} label={held.name} />
          <ExtensionContent
            key={held.name}
            content={held.options}
            form="narrow"
            part="tool-options"
          />
        </>
      )}
    </div>
  );
}
