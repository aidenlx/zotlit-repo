import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { Menu } from "obsidian";

import { colorDot } from "@zotlit/obsidian-kit/components/color-dot.tsx";
import { menuEvent, menuSections } from "@zotlit/obsidian-kit/menu-events.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import {
  ANNOTATION_COLORS,
  annotationColorLabel,
  isColor,
} from "@zotlit/plugin-kernel/annotation-colors.ts";

import type { MarkTool } from "./tools.ts";

declare module "@zotlit/obsidian-kit/menu-events.ts" {
  interface ZotLitMenuEvents {
    "zotlit:annotation-color-menu":
      | {
          source: "annotation-view" | "pdf-mark";
          annotations: readonly AnnotationRecord[];
        }
      | { source: "pdf-tool"; tool: MarkTool };
  }
}

export const annotationColorMenu = menuEvent("zotlit:annotation-color-menu", [
  "color",
  "ink-width",
  "font-size",
  "",
]);

const SECTION = menuSections(annotationColorMenu);

export interface ColorMenuInput {
  colors: readonly (string | null)[];
  onSelect: (hex: string) => void;
}

export function buildColorMenu(
  menu: Menu,
  { colors, onSelect }: ColorMenuInput,
): void {
  menu.setNoIcon();
  for (const hex of ANNOTATION_COLORS) {
    menu.addItem((item) =>
      item
        .setSection(SECTION.color)
        .setTitle(swatchTitle(hex))
        .setChecked(
          colors.length > 0 && colors.every((color) => isColor(color, hex)),
        )
        .onClick(() => onSelect(hex)),
    );
  }
}

function swatchTitle(hex: string): DocumentFragment {
  return createFragment((frag) => {
    const row = frag.createSpan({
      cls: cn("zt:inline-flex zt:items-center zt:gap-2"),
    });
    row.createSpan({
      cls: cn(
        colorDot({ variant: "dot", size: "md", channel: "swatch" }),
        "zt:shrink-0",
      ),
      attr: { style: `--zt-swatch-color: ${hex}` },
    });
    row.createSpan({ text: annotationColorLabel(hex) });
  });
}
