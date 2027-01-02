import type { CSSProperties } from "react";

import {
  ANNOTATION_COLORS,
  annotationColorLabel,
  isColor,
} from "@zotlit/plugin-kernel/annotation-colors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";

export function ColorRow(props: {
  readonly value: string;
  readonly onPick: (color: string) => void;
}) {
  const nameId = useUniqueId();
  return (
    <div
      role="group"
      aria-labelledby={nameId}
      className="zt:flex zt:min-w-0 zt:flex-1 zt:basis-72"
    >
      <span id={nameId} hidden>
        {m.pdf_toolbar_color()}
      </span>
      {ANNOTATION_COLORS.map((color) => (
        <div
          key={color}
          role="button"
          tabIndex={0}
          aria-label={annotationColorLabel(color)}
          aria-pressed={isColor(props.value, color)}
          style={{ "--zt-swatch-color": color } as CSSProperties}
          className="zt:grid zt:h-11 zt:flex-1 zt:place-items-center"
          onClick={() => props.onPick(color)}
        >
          <span className="zt:size-7 zt:rounded-md zt:bg-(--zt-swatch-color)" />
        </div>
      ))}
    </div>
  );
}
