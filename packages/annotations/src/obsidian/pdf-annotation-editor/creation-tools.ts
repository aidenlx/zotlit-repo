import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ReaderTool } from "@zotlit/reader-api";

import type { MarkTool } from "./tools.ts";
import { MARK_TOOLS } from "./tools.ts";

import { editingBlockedReason } from "#obsidian/annot-view/card-controls.ts";
import { IDLE } from "#obsidian/annotation-repository/write.ts";

const TOOL_FACE: Record<MarkTool, { icon: string; name: () => string }> = {
  highlight: { icon: "highlighter", name: m.pdf_toolbar_highlight },
  underline: { icon: "underline", name: m.pdf_toolbar_underline },
  note: { icon: "sticky-note", name: m.pdf_toolbar_note },
  text: { icon: "type", name: m.pdf_toolbar_text },
  image: { icon: "square-dashed-mouse-pointer", name: m.pdf_toolbar_image },
  ink: { icon: "pencil", name: m.pdf_toolbar_ink },
};

/** A tool as the reader draws it, before the binding adds what happens in the hand. */
export interface CreationTool extends Omit<ReaderTool, "held"> {
  readonly id: MarkTool;
}

export function creationTools({
  colors,
  capability,
  now,
}: {
  readonly colors: Readonly<Record<MarkTool, string>>;
  readonly capability: EditingCapability;
  readonly now: Temporal.Instant;
}): readonly CreationTool[] {
  const blocked = editingBlockedReason(capability, IDLE, now);
  return MARK_TOOLS.map((id) => {
    const { icon, name } = TOOL_FACE[id];
    return {
      id,
      icon,
      name: name(),
      blocked,
      color: colors[id],
      options: null,
    };
  });
}
