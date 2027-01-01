/** @jsxImportSource preact */
import type { OfferedTool } from "#/core/shell/tools.ts";
import { useAtomValue } from "@effect/atom-react";
import type { FunctionComponent, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

import { useKeepFocusInReader, useReturnFocusToTools } from "./focus.ts";
import { ToolButton } from "./native/tool-button.tsx";
import { MovableBar } from "./tool-bar.tsx";
import type { ToolbarParts } from "./tool-lane.tsx";
import { ToolsInBar } from "./tool-row.tsx";
import { ToolWordsBox } from "./tool-words.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isOffered } from "#/core/shell/machine.ts";
import { isSmall } from "#/core/shell/state.ts";

export function ToolsButton(): JSX.Element | null {
  const next = useAtomValue(useChrome().nextTool);
  return next && <OfferedToolsButton next={next} />;
}

function OfferedToolsButton(props: {
  readonly next: OfferedTool;
}): JSX.Element {
  const { host, shell, tools } = useChrome();
  const { next } = props;
  const state = useAtomValue(shell);
  const allRef = useRef<HTMLDivElement>(null);
  const keepFocusInReader = useKeepFocusInReader();
  useReturnFocusToTools(allRef);
  const on = state.tool !== "off";
  const small = isSmall(state);
  return (
    <div
      ref={allRef}
      className="zpr:relative zpr:flex"
      onMouseDown={keepFocusInReader}
    >
      <ToolButton
        icon={next.tool.icon}
        part="tools"
        label={host.t("pdf_reader_tools")}
        blockedReason={on ? null : next.tool.blocked}
        disabled={!on && !isOffered(state)}
        isActive={on}
        aria-expanded={on}
        data-tooltip-position={small ? "top" : "left"}
        onClick={() => tools.toggle()}
      />
      {!on && <ToolWordsBox side={small ? "top" : "left"} />}
    </div>
  );
}

let loaded: ToolbarParts | null = null;

function withLazyToolbar(
  Part: FunctionComponent<{ readonly toolbar: ToolbarParts }>,
): FunctionComponent {
  return function Opened() {
    const [toolbar, setToolbar] = useState(loaded);
    useEffect(() => {
      if (toolbar) return;
      void import("./ui/toolbar.tsx").then((parts) => {
        loaded = parts;
        setToolbar(parts);
      });
    }, [toolbar]);
    return toolbar && <Part toolbar={toolbar} />;
  };
}

export const ToolRow = withLazyToolbar(ToolsInBar);

export const ToolBar = withLazyToolbar(MovableBar);
