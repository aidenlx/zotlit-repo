import type { SizedTool } from "#obsidian/pdf-annotation-editor/tools.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { nearestIn } from "@zotlit/ui/slider/model.ts";

import { TOOL_SIZES } from "#obsidian/pdf-annotation-editor/tools.ts";

export const SIZE_NAME: Record<SizedTool, () => string> = {
  ink: m.pdf_toolbar_ink_width,
  text: m.pdf_toolbar_text_size,
};

export function typedSize(tool: SizedTool, text: string): number | null {
  const size = Number.parseFloat(text.replace(",", "."));
  return Number.isFinite(size) ? nearestIn(size, TOOL_SIZES[tool].range) : null;
}
