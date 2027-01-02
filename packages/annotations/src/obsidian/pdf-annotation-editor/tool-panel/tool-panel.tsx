import type { ReaderSurface } from "#obsidian/pdf-annotation-editor/reader-surface-model.ts";
import type {
  MarkTool,
  SizedTool,
  ToolColorStore,
} from "#obsidian/pdf-annotation-editor/tools.ts";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ContentNode } from "@zotlit/reader-api";

import { ColorRow } from "./color-row.tsx";
import { SizeControl } from "./size-control.tsx";
import { SizeSample } from "./size-sample.tsx";

import { setToolColor } from "#obsidian/pdf-annotation-editor/reader-surface-model.ts";
import { isSizedTool } from "#obsidian/pdf-annotation-editor/tools.ts";
import "./tool-panel.css";

const SAMPLE_STAYS_MS = 900;

export interface ToolPanelDeps {
  readonly surface: ReaderSurface;
  readonly colors: ToolColorStore;
  readonly pane: HTMLElement;
  readonly pixelsPerPoint: () => number | null;
}

function ToolSize(
  props: Omit<ToolPanelDeps, "surface"> & {
    readonly tool: SizedTool;
    readonly color: string;
    readonly container: HTMLElement;
  },
) {
  const { tool, color, colors, pane, container, pixelsPerPoint } = props;
  const [size, setSize] = useState(() => colors.size(tool));
  const [changed, setChanged] = useState<number | null>(null);
  useEffect(() => {
    if (changed === null) return;
    const { win } = container;
    const timer = win.setTimeout(() => setChanged(null), SAMPLE_STAYS_MS);
    return () => win.clearTimeout(timer);
  }, [changed, container]);
  const change = (next: number) => {
    setSize(next);
    setChanged(next);
  };
  const scale = changed === null ? null : pixelsPerPoint();
  return (
    <>
      <SizeControl
        tool={tool}
        color={color}
        size={size}
        onChange={change}
        onCommit={(next) => {
          change(next);
          colors.setSize(tool, next);
        }}
      />
      {scale !== null && (
        <SizeSample
          tool={tool}
          color={color}
          pixels={size * scale}
          panel={
            container.closest<HTMLElement>("[data-zpr-part='tool-panel']") ??
            container
          }
          pane={pane}
        />
      )}
    </>
  );
}

function ToolPanel(
  props: ToolPanelDeps & {
    readonly tool: MarkTool;
    readonly container: HTMLElement;
  },
) {
  const { tool, surface, colors } = props;
  const color = useAtomValue(surface.model.toolColors)[tool];
  return (
    <div className="zt:flex zt:flex-wrap zt:items-center zt:gap-x-6 zt:gap-y-1 zt:px-4 zt:pb-3">
      <ColorRow
        value={color}
        onPick={(picked) =>
          setToolColor(surface, colors, { tool, color: picked })
        }
      />
      {isSizedTool(tool) && <ToolSize {...props} tool={tool} color={color} />}
    </div>
  );
}

export const toolPanel = (
  tool: MarkTool,
  deps: ToolPanelDeps,
): ContentNode => ({
  mount: (container) => {
    container.addClass("zt-root");
    const root = createRoot(container);
    root.render(
      <ViewRegistryProvider registry={deps.surface.registry}>
        <ToolPanel {...deps} tool={tool} container={container} />
      </ViewRegistryProvider>,
    );
    return { unmount: () => root.unmount(), save: null };
  },
});
