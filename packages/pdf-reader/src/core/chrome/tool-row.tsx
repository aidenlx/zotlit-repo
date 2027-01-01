/** @jsxImportSource preact */
import type { JSX } from "preact";
import { useRef } from "preact/hooks";

import {
  hideArrowsFromExtensions,
  useKeepFocusInReader,
  useFocusHeldToolAfterButton,
  useReturnFocusToTools,
} from "./focus.ts";
import type { ToolbarParts } from "./tool-lane.tsx";
import { ToolLane } from "./tool-lane.tsx";

export function ToolsInBar(props: {
  readonly toolbar: ToolbarParts;
}): JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null);
  const keepFocusInReader = useKeepFocusInReader();
  useReturnFocusToTools(rowRef);
  useFocusHeldToolAfterButton(rowRef);
  return (
    <div
      ref={rowRef}
      data-zpr-part="tool-row"
      onMouseDown={keepFocusInReader}
      onKeyDown={hideArrowsFromExtensions}
      className="zpr:relative zpr:flex zpr:h-full zpr:min-w-0 zpr:flex-1"
    >
      <ToolLane toolbar={props.toolbar} nameSide="top" toolsShareRoom />
    </div>
  );
}
