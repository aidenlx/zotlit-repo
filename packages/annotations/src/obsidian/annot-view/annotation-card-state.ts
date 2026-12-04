import type {
  CardControl,
  CardControls,
  HeldDraft,
} from "#obsidian/annot-view/card-controls.ts";
import type { EditorSurface } from "#obsidian/annot-view/editor-sheet.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  AnnotationRecord,
  TextField,
  TextFieldDraft,
  WriteConflict,
} from "#obsidian/annotation-repository/service.ts";

import {
  annotationBlocks,
  heldTextDraft,
} from "#obsidian/annot-view/card-controls.ts";

export interface CardOffer extends Omit<CardControls, "comment" | "text"> {
  comment: CardControl | null;
  text: CardControl | null;
}

export function cardOffer(
  controls: CardControls,
  selectedAlone: boolean,
): CardOffer {
  return selectedAlone ? controls : { ...controls, comment: null, text: null };
}

export type FieldDraftPanelState =
  | { kind: "conflict"; conflict: WriteConflict; text: string }
  | { kind: "held"; held: HeldDraft };

export function fieldDraftPanelState(options: {
  annotation: AnnotationRecord;
  field: TextField;
  draft: TextFieldDraft | null;
  capability: EditingCapability;
  now: Temporal.Instant;
}): FieldDraftPanelState | null {
  const { annotation, field, draft, capability, now } = options;
  if (draft?.state.kind === "conflict") {
    return {
      kind: "conflict",
      conflict: {
        write: field,
        attempted: draft.text,
        fresh: draft.state.fresh,
      },
      text: draft.text,
    };
  }
  const blocks = annotationBlocks({ annotation, capability, now });
  const held = heldTextDraft(field, draft, { block: blocks[field], now });
  return held && { kind: "held", held };
}

export function fieldSurface(field: TextField): EditorSurface {
  return field === "comment" ? "card" : "excerpt";
}
