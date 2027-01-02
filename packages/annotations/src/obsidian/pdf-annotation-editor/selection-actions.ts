import {
  ANNOTATION_COLORS,
  annotationColorLabel,
  offeredSwatches,
} from "@zotlit/plugin-kernel/annotation-colors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  MadeMark,
  ReaderColor,
  SelectedText,
  SelectionActions,
} from "@zotlit/reader-api";

import type { WordMarksOffered } from "./reader-surface-state.ts";
import type { SelectionTool } from "./tools.ts";

import { capabilityBlock } from "#obsidian/annot-view/card-controls.ts";

const RECENT_COLORS = 3;

export interface WordMarks {
  mark(
    words: SelectedText,
    mark: { readonly type: SelectionTool; readonly color: string },
  ): Promise<MadeMark | null>;
  comment(words: SelectedText): void;
  allowEditing(): void;
}

const readerColor = (value: string): ReaderColor => ({
  value,
  name: annotationColorLabel(value),
});

export function selectionActions(
  { colors, recentColors, capability, now }: WordMarksOffered,
  marks: WordMarks,
): SelectionActions {
  const block = capabilityBlock(capability, now);
  if (block)
    return {
      marks: {
        kind: "blocked",
        reason: block.reason,
        action: block.action && {
          name: m.capability_enable_editing(),
          run: () => marks.allowEditing(),
        },
      },
      actions: [],
    };
  return {
    marks: {
      kind: "ready",
      colors: ANNOTATION_COLORS.map(readerColor),
      recent: offeredSwatches(recentColors, RECENT_COLORS).map(readerColor),
      color: readerColor(colors.highlight),
      mark: (words, { value }) =>
        marks.mark(words, { type: "highlight", color: value }),
      comment: (words) => marks.comment(words),
    },
    actions: [
      {
        id: "underline",
        icon: "underline",
        name: m.pdf_toolbar_underline(),
        blocked: null,
        key: "u",
        run: async (words) => {
          const made = await marks.mark(words, {
            type: "underline",
            color: colors.underline,
          });
          return made !== null;
        },
      },
    ],
  };
}
