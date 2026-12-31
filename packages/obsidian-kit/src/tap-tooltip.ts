import { displayTooltip } from "obsidian";
import type { MouseEvent } from "react";

import { Platform } from "#platform.ts";

/** Obsidian opens no tooltip for a finger, so on mobile a tap opens this one. Spread it beside `tooltipAttrs` where the text stands nowhere else. */
export function tapTooltip(text: string): {
  onClick?: (event: MouseEvent<HTMLElement>) => void;
} {
  if (!Platform.isMobile) return {};
  return {
    onClick: (event) => {
      event.stopPropagation();
      displayTooltip(event.currentTarget, text);
    },
  };
}
