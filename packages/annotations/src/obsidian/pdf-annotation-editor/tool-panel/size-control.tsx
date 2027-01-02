import type { SizedTool } from "#obsidian/pdf-annotation-editor/tools.ts";
import type { CSSProperties } from "react";
import { useRef, useState } from "react";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { unlessComposing } from "@zotlit/ui/ime.ts";
import { Slider } from "@zotlit/ui/slider.ts";
import { progressOf, valueAfterKey } from "@zotlit/ui/slider/model.ts";

import { SIZE_NAME, typedSize } from "./sizes.ts";

import { TOOL_SIZES } from "#obsidian/pdf-annotation-editor/tools.ts";

interface SizeProps {
  readonly tool: SizedTool;
  readonly size: number;
  readonly onCommit: (size: number) => void;
}

function SizeField({ tool, size, onCommit }: SizeProps) {
  const [typed, setTyped] = useState<string | null>(null);
  const take = (text: string) => {
    setTyped(null);
    const next = typedSize(tool, text);
    if (next !== null && next !== size) onCommit(next);
  };
  return (
    <div className="zt:flex zt:shrink-0 zt:items-center zt:gap-1.5">
      <div className="zt:w-14">
        <input
          type="text"
          inputMode="decimal"
          enterKeyHint="done"
          autoComplete="off"
          aria-label={SIZE_NAME[tool]()}
          value={typed ?? String(size)}
          className="zt:w-full zt:text-center zt:tabular-nums"
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onBlur={(event) => take(event.currentTarget.value)}
          onKeyDown={unlessComposing((event) => {
            const text = event.currentTarget.value;
            if (event.key === "Enter") {
              event.preventDefault();
              take(text);
              return;
            }
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            const value = typedSize(tool, text) ?? size;
            const { range } = TOOL_SIZES[tool];
            setTyped(null);
            onCommit(
              valueAfterKey(event.key, { value, range, direction: "ltr" })!,
            );
          })}
        />
      </div>
      <span aria-hidden="true" className="zt:text-sm zt:text-muted-foreground">
        {m.pdf_toolbar_size_unit()}
      </span>
    </div>
  );
}

export function SizeControl(
  props: SizeProps & {
    readonly color: string;
    readonly onChange: (size: number) => void;
  },
) {
  const { tool, size, color, onChange, onCommit } = props;
  const thumb = useRef<HTMLSpanElement>(null);
  const { range } = TOOL_SIZES[tool];
  const look = {
    "--zt-slider-progress": progressOf(size, range),
    "--zt-slider-color": color,
  } as CSSProperties;
  return (
    <div
      style={look}
      className="zt:flex zt:min-w-0 zt:flex-1 zt:basis-64 zt:items-center zt:gap-3"
    >
      <Slider
        aria-label={SIZE_NAME[tool]()}
        className="zt-size-slider"
        value={size}
        range={range}
        valueText={m.pdf_toolbar_size_points({ size })}
        thumb={thumb}
        onValueChange={onChange}
        onValueCommitted={onCommit}
      >
        <span aria-hidden="true" className="zt-size-wedge" />
        <span ref={thumb} aria-hidden="true" className="zt-size-thumb" />
      </Slider>
      <SizeField tool={tool} size={size} onCommit={onCommit} />
    </div>
  );
}
