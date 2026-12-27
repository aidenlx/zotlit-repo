import type { Obstacle } from "#core/unsent-annotation/delivery.ts";
import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import type {
  MutationState,
  TextField,
  WriteConflict,
} from "#obsidian/annotation-repository/service.ts";

import { annotationColorLabel } from "@zotlit/plugin-kernel/annotation-colors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { AccessPrompt } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import type { CardBlock, VerbBlocks } from "./card-controls.ts";
import { conflictBlock, noRetryLands } from "./card-controls.ts";

import { asksForAccess } from "#core/unsent-annotation/delivery.ts";
import { LONGEST } from "#core/unsent-annotation/stored-form.ts";
import { isTextField } from "#obsidian/annotation-repository/write.ts";

export interface ConflictValue {
  label: string;
  value: string;
}

export type ConflictVerb =
  | "apply-again"
  | "keep-both"
  | "delete-anyway"
  | "allow-editing"
  | "discard";

interface ConflictAnswer {
  kind: ConflictVerb;
  label: string;
}

export interface ConflictAction extends ConflictAnswer {
  enabled: boolean;
}

export interface ConflictPanel {
  title: string;
  values: readonly ConflictValue[];
  prompt: string | null;
  actions: readonly ConflictAction[];
}

type PanelContent = Omit<ConflictPanel, "actions"> & {
  actions: readonly ConflictAnswer[];
};

const TEXT_FIELD_VERBS: Record<
  TextField,
  () => { applyAgain: string; discard: string }
> = {
  comment: () => ({
    applyAgain: m.annot_view_conflict_use_comment(),
    discard: m.annot_view_conflict_keep_zotero_comment(),
  }),
  text: () => ({
    applyAgain: m.annot_view_conflict_use_text(),
    discard: m.annot_view_conflict_keep_zotero_text(),
  }),
};

type UnsentDecision = Extract<
  UnsentStatus,
  { kind: "refused" | "deleted-in-zotero" }
>;

export type Decision = WriteConflict | UnsentDecision;

export function decisionOf(
  unsent: UnsentStatus | null,
  mutation: MutationState,
): Decision | null {
  if (unsent?.kind === "refused" || unsent?.kind === "deleted-in-zotero")
    return unsent;
  return mutation.kind === "conflict" ? mutation.conflict : null;
}

export const accessLabel = (unsent: UnsentStatus): string =>
  unsent.kind === "refused" && unsent.refusal.kind === "my-library-lost"
    ? m.annot_view_unsent_connect_again()
    : m.capability_enable_editing();

export const accessPrompt = (unsent: UnsentStatus): AccessPrompt | null =>
  unsent.kind === "refused" && asksForAccess(unsent)
    ? { reason: refusalText(unsent.refusal), action: accessLabel(unsent) }
    : null;

export type WaitingStatus = Extract<UnsentStatus, { kind: "waiting" }>;

export function waitingText({ cause, mayHaveArrived }: WaitingStatus): string {
  if (cause === "connection") return m.annot_view_unsent_reason_library_lost();
  return mayHaveArrived
    ? m.annot_view_unsent_unknown()
    : m.annot_view_unsent_waiting();
}

export function unsentTitle(unsent: UnsentStatus): string {
  if (unsent.kind === "deleted-in-zotero")
    return m.annot_view_unsent_deleted_title();
  if (unsent.mayHaveArrived) return m.annot_view_unsent_unknown();
  return unsent.kind === "refused" && unsent.wish === "delete"
    ? m.annot_view_unsent_refused_delete_title()
    : m.annot_view_unsent_refused_title();
}

export function decisionBlock(
  blocks: VerbBlocks,
  decision: Decision,
): CardBlock | null {
  return conflictBlock(blocks, "write" in decision ? decision.write : "color");
}

export function conflictPanel(
  decision: Decision,
  block: CardBlock | null = null,
): ConflictPanel {
  const panel =
    "write" in decision ? verbPanel(decision) : unsentPanel(decision, block);
  const isRefused = "kind" in decision && decision.kind === "refused";
  const lands = ({ kind }: ConflictAnswer) =>
    block === null ||
    isRefused ||
    kind === "discard" ||
    kind === "allow-editing";
  return {
    ...panel,
    actions: panel.actions
      .filter(({ kind }) => !noRetryLands(block) || kind === "discard")
      .map((action) => ({ ...action, enabled: lands(action) })),
  };
}

function unsentPanel(
  decision: UnsentDecision,
  block: CardBlock | null,
): PanelContent {
  const again = (label: string): ConflictAnswer =>
    block?.action === "allow-editing" || asksForAccess(decision)
      ? { kind: "allow-editing", label: accessLabel(decision) }
      : { kind: "apply-again", label };
  if (decision.kind === "deleted-in-zotero")
    return {
      title: unsentTitle(decision),
      values: [],
      prompt: m.annot_view_unsent_deleted_prompt(),
      actions: [
        again(m.annot_view_unsent_keep()),
        { kind: "discard", label: m.annot_view_unsent_delete_here() },
      ],
    };
  const { refusal, wish, onlyCopy } = decision;
  const keepsZotero = onlyCopy
    ? m.annot_view_conflict_discard()
    : m.annot_view_unsent_keep_zotero();
  return {
    title: unsentTitle(decision),
    values: [],
    prompt: refusalText(refusal),
    actions: [
      ...(refusal.kind === "too-long"
        ? []
        : [again(m.annot_view_unsent_try_again())]),
      {
        kind: "discard",
        label: wish === "delete" ? m.annot_view_unsent_keep() : keepsZotero,
      },
    ],
  };
}

export function refusalText(refusal: Obstacle): string {
  switch (refusal.kind) {
    case "no-write-access":
      return m.annot_view_unsent_reason_no_access();
    case "my-library-lost":
      return m.annot_view_unsent_reason_library_lost();
    case "group-lost":
      return m.annot_view_unsent_reason_left_group();
    case "library-read-only":
      return m.capability_group_read_only_detail();
    case "pdf-not-in-zotero":
      return m.annot_view_unsent_reason_no_pdf();
    case "too-large":
      return m.annot_view_unsent_reason_too_large();
    case "too-long": {
      const limit = LONGEST[refusal.field];
      return refusal.field === "text"
        ? m.annot_view_unsent_reason_text_too_long({ limit })
        : m.annot_view_unsent_reason_tag_too_long({ limit });
    }
    case "invalid":
      return m.annot_view_unsent_reason_invalid({ message: refusal.message });
  }
}

function verbPanel(conflict: WriteConflict): PanelContent {
  const verbs = isTextField(conflict.write)
    ? TEXT_FIELD_VERBS[conflict.write]()
    : null;
  const discard: ConflictAnswer = {
    kind: "discard",
    label: verbs?.discard ?? m.annot_view_conflict_discard(),
  };
  const keepBoth: ConflictAnswer = {
    kind: "keep-both",
    label: m.annot_view_conflict_keep_both(),
  };
  if (conflict.write === "delete") {
    return {
      title: m.annot_view_conflict_title(),
      values: [],
      prompt: m.annot_view_conflict_delete_prompt(),
      actions: [
        {
          kind: "delete-anyway",
          label: m.annot_view_conflict_delete_anyway(),
        },
        { kind: "discard", label: m.annot_view_unsent_keep() },
      ],
    };
  }
  if (conflict.write === "geometry") {
    const { attempted, fresh } = conflict;
    return {
      title: m.annot_view_conflict_title(),
      values:
        attempted.text === undefined
          ? []
          : [
              {
                label: m.annot_view_conflict_fresh(),
                value: fresh.text || m.annot_view_conflict_no_value(),
              },
              {
                label: m.annot_view_conflict_attempted(),
                value: attempted.text,
              },
            ],
      prompt: m.annot_view_conflict_geometry_prompt(),
      actions: [
        { kind: "apply-again", label: m.annot_view_conflict_apply_again() },
        discard,
      ],
    };
  }
  const show = (value: string | null): string =>
    value === null || value === ""
      ? m.annot_view_conflict_no_value()
      : conflict.write === "color"
        ? annotationColorLabel(value.toLowerCase())
        : value;
  return {
    title: m.annot_view_conflict_title(),
    values: [
      { label: m.annot_view_conflict_fresh(), value: show(conflict.fresh) },
      {
        label: m.annot_view_conflict_attempted(),
        value: show(conflict.attempted),
      },
    ],
    prompt: null,
    actions: [
      {
        kind: "apply-again",
        label: verbs?.applyAgain ?? m.annot_view_conflict_apply_again(),
      },
      ...(conflict.write === "comment" ? [keepBoth] : []),
      discard,
    ],
  };
}
