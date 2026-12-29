import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { CapabilityAffordance } from "#obsidian/annotation-repository/capability-copy.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import type {
  AnnotationRecord,
  TextFieldDraft,
  AnnotationState,
  TagDraft,
} from "#obsidian/annotation-repository/service.ts";
import type {
  AnnotationTag,
  InkPosition,
  MutationState,
  TextPosition,
} from "#obsidian/annotation-repository/write.ts";

import { markupToPlainText } from "@zotlit/db/annotation-markup";
import type { SelectedText } from "@zotlit/pdf-structure";
import { offeredSwatches } from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { SendCondition } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import type {
  CreatePopupControl,
  CreatePopupRowInput,
} from "./create-popup.tsx";
import { createPopupRow } from "./create-popup.tsx";
import type { CreationToolbarControl } from "./creation-toolbar.ts";
import { creationToolbar } from "./creation-toolbar.ts";
import type { TextMeasure } from "./free-text-layout.ts";
import { fitStoredTextBox } from "./free-text-layout.ts";
import type {
  EditablePosition,
  Grip,
  PdfPoint,
  PdfRect,
} from "./geometry-edit.ts";
import {
  capturesImage,
  isEditablePosition,
  sameGeometry,
} from "./geometry-edit.ts";
import type { MarkPopupRowInput, MarkPopupVerb } from "./mark-popup.tsx";
import { markPopupRow } from "./mark-popup.tsx";
import type { AnnotationTool, MarkTool, SelectionTool } from "./tools.ts";
import { gestureOf, isSelectionTool, selectionToolOf } from "./tools.ts";

import { sameKeys } from "#core/annot-view/card-selection.ts";
import { lockBlock } from "#core/annotation-repository/lock.ts";
import {
  annotationBlocks,
  editingLive,
} from "#obsidian/annot-view/card-controls.ts";
import { editingCapabilityAffordance } from "#obsidian/annotation-repository/capability-copy.ts";
import {
  capabilityReason,
  editingOffered,
  sameDeadline,
} from "#obsidian/annotation-repository/capability.ts";
import {
  markIdOf,
  presentKey,
} from "#obsidian/annotation-repository/core/model.ts";
import { IDLE, writePosition } from "#obsidian/annotation-repository/write.ts";

export interface AnchorAt {
  pageIndex: number;
  fx: number;
  fy: number;
  /** The top of the line the anchor sits under, as a page fraction. */
  top?: number;
}

export interface Adjustment {
  grip: Grip;
  from: PdfPoint;
  proposal: EditablePosition;
  text?: string;
  phase: "pressed" | "dragging" | "saving";
}

export interface Capture {
  kind: "capture";
  pageIndex: number;
  from: PdfPoint;
  rect: PdfRect;
  phase: "pressed" | "dragging" | "saving";
}

export interface TextDraft {
  kind: "text-draft";
  key: NewAnnotationKey;
  pageIndex: number;
  fontSize: number;
  color: string;
  rotation: 0;
  box: PdfRect;
  text: string;
  step: "typing" | "saving";
}

export interface HighlightDraft {
  kind: "create";
  key: NewAnnotationKey;
  captured: SelectedText;
  anchorAt: AnchorAt;
  comment: string;
  commenting: boolean;
  tool: SelectionTool;
  color: string;
  step: "writing" | "adjusting" | "saving";
}

export type FloatingDraft = HighlightDraft | TextDraft;

export type Floating =
  | { kind: "none" }
  | {
      kind: "selected";
      key: string;
      stack: readonly string[];
      index: number;
      quiet: boolean;
      commenting: boolean;
      tagging: boolean;
      adjust?: Adjustment;
    }
  | {
      kind: "group";
      keys: readonly string[];
    }
  | HighlightDraft
  | Capture
  | TextDraft;

export interface LiveStroke extends InkPosition {
  color: string;
}

export interface PendingStroke extends InkPosition {
  id: number;
  color: string;
  key?: string;
}

export interface ReaderSurfaceState {
  armed: MarkTool | null;
  marksVisible: boolean;
  colors: Readonly<Record<AnnotationTool, string>>;
  recentColors: readonly string[];
  capability: EditingCapability;
  capabilityAt: Temporal.Instant;
  send: SendCondition | null;
  revealsInView: boolean;
  now: Temporal.Instant;
  floating: Floating;
  liveStroke: LiveStroke | null;
  pendingStrokes: readonly PendingStroke[];
  records: readonly AnnotationRecord[];
  mutations: ReadonlyMap<string, MutationState>;
  unsent: ReadonlyMap<string, UnsentStatus>;
  commentDrafts: ReadonlyMap<string, TextFieldDraft>;
  tagDrafts: ReadonlyMap<string, TagDraft>;
}

export type Transition = (state: ReaderSurfaceState) => ReaderSurfaceState;

export type Step<A> = (state: ReaderSurfaceState) => [A, ReaderSurfaceState];

export function initialReaderSurfaceState({
  colors,
  recentColors = [],
  capability,
  revealsInView = true,
  now,
}: Pick<ReaderSurfaceState, "colors" | "capability" | "now"> &
  Partial<
    Pick<ReaderSurfaceState, "recentColors" | "revealsInView">
  >): ReaderSurfaceState {
  return {
    armed: null,
    marksVisible: true,
    colors,
    recentColors,
    capability,
    capabilityAt: now,
    send: null,
    revealsInView,
    now,
    floating: NONE,
    liveStroke: null,
    pendingStrokes: [],
    records: [],
    mutations: new Map(),
    unsent: new Map(),
    commentDrafts: new Map(),
    tagDrafts: new Map(),
  };
}

export const arm =
  (tool: MarkTool | null): Transition =>
  (state) => {
    const gesture = gestureOf(tool);
    const next =
      (gesture === "click" || gesture === "stroke") &&
      state.floating.kind !== "text-draft"
        ? clearFloating(state)
        : state;
    if (state.armed === tool) return next;
    const armed = { ...next, armed: tool };
    if (!isSelectionTool(tool ?? state.armed)) return armed;
    const draftTool = selectionToolOf(tool);
    return editDraft({ tool: draftTool, color: state.colors[draftTool] })(
      armed,
    );
  };

export const colorTool =
  (tool: AnnotationTool, colors: ReaderSurfaceState["colors"]): Transition =>
  (state) => {
    const { floating } = state;
    const next = { ...state, colors };
    return floating.kind === "create" && floating.tool === tool
      ? editDraft({ color: colors[tool] })(next)
      : next;
  };

export const toggleMarks: Transition = (state) => ({
  ...state,
  marksVisible: !state.marksVisible,
});

export const ingestCapability =
  (capability: EditingCapability, now: Temporal.Instant): Transition =>
  (state) =>
    sameCapability(state.capability, capability)
      ? tick(now)(state)
      : { ...state, capability, capabilityAt: now, now };

export const tick =
  (now: Temporal.Instant): Transition =>
  (state) =>
    state.now === now ? state : { ...state, now };

const NONE: Floating = { kind: "none" };

function withFloating(
  state: ReaderSurfaceState,
  floating: Floating,
): ReaderSurfaceState {
  return state.floating === floating ? state : { ...state, floating };
}

const editDraft =
  (
    change: Partial<Pick<HighlightDraft, "comment" | "tool" | "color">>,
  ): Transition =>
  (state) =>
    state.floating.kind === "create" && state.floating.step !== "saving"
      ? withFloating(state, { ...state.floating, ...change })
      : state;

export const selectMark =
  (
    key: string | null,
    {
      stack,
      quiet = false,
      commenting = false,
    }: {
      stack?: readonly string[];
      quiet?: boolean;
      commenting?: boolean;
    } = {},
  ): Transition =>
  (state) => {
    const { floating } = state;
    if (key === null) return clearFloating(state);
    const same = floating.kind === "selected" && floating.key === key;
    return withFloating(
      state,
      selectedMark(key, stack, {
        quiet,
        commenting: commenting || (same && floating.commenting),
        tagging: !commenting && same && floating.tagging,
      }),
    );
  };

function selectedMark(
  key: string,
  stack: readonly string[] | undefined,
  state: { quiet: boolean; commenting: boolean; tagging: boolean },
): Extract<Floating, { kind: "selected" }> {
  const held = stack?.includes(key) ? stack : [key];
  return {
    kind: "selected",
    key,
    stack: held,
    index: held.indexOf(key),
    ...state,
  };
}

export const selectGroup =
  (keys: readonly string[]): Transition =>
  (state) =>
    withFloating(state, { kind: "group", keys: [...keys] });

export type PopuplessFloating = Extract<
  Floating,
  { kind: "none" | "capture" | "text-draft" | "group" }
>;

export function drawsNoPopup(
  floating: Floating,
): floating is PopuplessFloating {
  return (
    floating.kind === "none" ||
    floating.kind === "capture" ||
    floating.kind === "text-draft" ||
    floating.kind === "group"
  );
}

export const clearFloating: Transition = (state) => withFloating(state, NONE);

type DraftSelection = Pick<HighlightDraft, "key" | "captured" | "anchorAt">;

function beginDraft(
  state: ReaderSurfaceState,
  { key, captured, anchorAt }: DraftSelection,
  step: "writing" | "adjusting",
): ReaderSurfaceState {
  const { armed, colors } = state;
  const tool = selectionToolOf(armed);
  return withFloating(state, {
    kind: "create",
    key,
    captured,
    anchorAt,
    comment: "",
    commenting: false,
    tool,
    color: colors[tool],
    step,
  });
}

/** The draft that the user adjusts keeps its own key. */
export const captureSelection =
  (selection: DraftSelection): Transition =>
  (state) => {
    const { floating } = state;
    if (floating.kind !== "create" || floating.step !== "adjusting")
      return beginDraft(state, selection, "writing");
    const { captured, anchorAt } = selection;
    return withFloating(state, {
      ...floating,
      captured,
      anchorAt,
      step: "writing",
    });
  };

/** The adjusted selection of a draft that saves becomes a new draft at `key`. */
export const adjustSelection =
  (key: NewAnnotationKey): Transition =>
  (state) => {
    const { floating } = state;
    if (floating.kind !== "create") return state;
    return floating.step === "saving"
      ? beginDraft(state, { ...floating, key }, "adjusting")
      : withFloating(state, { ...floating, step: "adjusting" });
  };

export const pressTool =
  (pressed?: SelectionTool, color?: string): Transition =>
  (state) => {
    const { floating, colors, capability } = state;
    if (
      floating.kind !== "create" ||
      floating.step === "saving" ||
      !(editingLive(capability) || hasWords(floating))
    )
      return state;
    const tool = pressed ?? floating.tool;
    return withFloating(state, {
      ...floating,
      tool,
      color: color ?? (tool === floating.tool ? floating.color : colors[tool]),
      step: "saving",
    });
  };

/** The draft that ends with the step from `before` to `now`, and has to be saved. */
export function endedDraft(
  now: FloatingDraft | null,
  before: FloatingDraft | null,
): FloatingDraft | null {
  if (!before || before.step === "saving") return null;
  if (now?.key === before.key) return now.step === "saving" ? now : null;
  return hasWords(before) ? before : null;
}

/** A draft whose save failed takes changes again. */
export const reopenDraft =
  (key: string): Transition =>
  (state) => {
    const draft = selectDraft(state);
    if (draft?.key !== key) return state;
    return withFloating(
      state,
      draft.kind === "create"
        ? { ...draft, step: "writing" }
        : { ...draft, step: "typing" },
    );
  };

export const escapeDraft: Transition = (state) => {
  const { floating } = state;
  if (floating.kind !== "create") return state;
  if (hasWords(floating)) return clearFloating(state);
  const cancelled = editDraft({ comment: "" })(state);
  return floating.commenting
    ? setCommenting(false)(cancelled)
    : clearFloating(cancelled);
};

export const stepStack: Transition = (state) => {
  const { floating } = state;
  if (floating.kind !== "selected" || floating.stack.length < 2) return state;
  const index = (floating.index + 1) % floating.stack.length;
  const { adjust: _adjust, ...selected } = floating;
  return withFloating(state, {
    ...selected,
    key: floating.stack[index]!,
    index,
    commenting: false,
    tagging: false,
  });
};

export const beginAdjust =
  ({ grip, from }: Pick<Adjustment, "grip" | "from">): Transition =>
  (state) => {
    const { floating, records } = state;
    if (floating.kind !== "selected") return state;
    const position = records.find(({ key }) => key === floating.key)?.position;
    if (!position || !isEditablePosition(position)) return state;
    return withFloating(state, {
      ...floating,
      adjust: { grip, from, proposal: position, phase: "pressed" },
    });
  };

export const moveAdjust =
  (proposal: EditablePosition, text?: string): Transition =>
  (state) => {
    const { floating } = state;
    if (floating.kind !== "selected" || !floating.adjust) return state;
    const { adjust } = floating;
    if (adjust.phase === "saving") return state;
    if (adjust.phase === "dragging" && sameGeometry(adjust.proposal, proposal))
      return state;
    return withFloating(state, {
      ...floating,
      adjust: {
        ...adjust,
        proposal,
        ...(text !== undefined && { text }),
        phase: "dragging",
      },
    });
  };

export const cancelAdjust: Transition = (state) => {
  const { floating } = state;
  if (floating.kind !== "selected" || !floating.adjust) return state;
  const { adjust: _adjust, ...selected } = floating;
  return withFloating(state, selected);
};

export const endAdjust: Step<EditablePosition | null> = (state) => {
  const { floating, records } = state;
  if (floating.kind !== "selected" || !floating.adjust) return [null, state];
  const { adjust } = floating;
  if (adjust.phase === "saving") return [null, state];
  const confirmed = records.find(({ key }) => key === floating.key)?.position;
  if (
    !confirmed ||
    !isEditablePosition(confirmed) ||
    sameGeometry(confirmed, adjust.proposal)
  )
    return [null, cancelAdjust(state)];
  return [
    adjust.proposal,
    withFloating(state, {
      ...floating,
      adjust: { ...adjust, phase: "saving" },
    }),
  ];
};

export const beginCapture =
  ({ pageIndex, from }: Pick<Capture, "pageIndex" | "from">): Transition =>
  (state) =>
    state.floating.kind === "capture"
      ? state
      : withFloating(state, {
          kind: "capture",
          pageIndex,
          from,
          rect: [from[0], from[1], from[0], from[1]],
          phase: "pressed",
        });

export const moveCapture =
  (rect: PdfRect): Transition =>
  (state) => {
    const { floating } = state;
    if (floating.kind !== "capture" || floating.phase === "saving")
      return state;
    if (
      floating.phase === "dragging" &&
      floating.rect.every((value, index) => value === rect[index])
    )
      return state;
    return withFloating(state, { ...floating, rect, phase: "dragging" });
  };

export const endCapture: Step<PdfRect | null> = (state) => {
  const { floating } = state;
  if (floating.kind !== "capture" || floating.phase === "saving")
    return [null, state];
  if (!capturesImage(floating.rect)) return [null, cancelCapture(state)];
  return [floating.rect, withFloating(state, { ...floating, phase: "saving" })];
};

export const cancelCapture: Transition = (state) =>
  state.floating.kind === "capture" ? clearFloating(state) : state;

export const openTextDraft =
  ({
    key,
    pageIndex,
    at,
    fontSize,
    color,
  }: Pick<TextDraft, "key" | "pageIndex" | "fontSize" | "color"> & {
    at: PdfPoint;
  }): Transition =>
  (state) => {
    const [x, y] = at;
    const half = fontSize / 2;
    return withFloating(
      { ...state, armed: null },
      {
        kind: "text-draft",
        key,
        pageIndex,
        fontSize,
        color,
        rotation: 0,
        box: [x - half, y - half, x + half, y + half],
        text: "",
        step: "typing",
      },
    );
  };

export const refitTextDraft =
  (
    text: string,
    { measure, pageBox }: { measure: TextMeasure; pageBox: readonly number[] },
  ): Transition =>
  (state) => {
    const draft = selectTextDraft(state);
    if (!draft || draft.step === "saving") return state;
    const box = fitStoredTextBox(
      text,
      {
        rects: [[...draft.box]],
        rotation: draft.rotation,
        fontSize: draft.fontSize,
      },
      { measure, pageBox },
    );
    return withFloating(state, { ...draft, text, box });
  };

export const finishTextDraft: Transition = (state) => {
  const draft = selectTextDraft(state);
  if (draft?.step !== "typing") return state;
  return hasWords(draft)
    ? withFloating(state, { ...draft, step: "saving" })
    : clearFloating(state);
};

export const setCommenting =
  (commenting: boolean): Transition =>
  (state) => {
    const { floating } = state;
    if (drawsNoPopup(floating) || floating.commenting === commenting)
      return state;
    return withFloating(
      state,
      floating.kind === "selected"
        ? {
            ...floating,
            commenting,
            tagging: commenting ? false : floating.tagging,
          }
        : { ...floating, commenting },
    );
  };

export const hasWords = (draft: FloatingDraft): boolean =>
  (draft.kind === "create"
    ? markupToPlainText(draft.comment)
    : draft.text
  ).trim() !== "";

export const typeComment = (comment: string): Transition =>
  editDraft({ comment });

export const setTagging =
  (tagging: boolean): Transition =>
  (state) => {
    const { floating } = state;
    if (floating.kind !== "selected" || floating.tagging === tagging)
      return state;
    return withFloating(state, {
      ...floating,
      tagging,
      commenting: tagging ? false : floating.commenting,
    });
  };

export const ingestRecords =
  (records: readonly AnnotationRecord[]): Transition =>
  (state) => ({
    ...state,
    records,
    floating: heldBy(state.floating, records),
    pendingStrokes: unheldStrokes(state.pendingStrokes, records),
  });

export const ingestRecord =
  (record: AnnotationRecord): Transition =>
  (state) => ({
    ...state,
    records: state.records.map((held) =>
      held.key === record.key ? record : held,
    ),
  });

function unheldStrokes(
  pending: readonly PendingStroke[],
  records: readonly AnnotationRecord[],
): readonly PendingStroke[] {
  if (pending.length === 0) return pending;
  const keys = new Set(records.map(({ key }) => key));
  const stored = new Set(
    records.flatMap(({ position, color }) =>
      position.kind === "pdf-ink" && color !== null
        ? [strokeIdentity(position, color)]
        : [],
    ),
  );
  const unheld = pending.filter(
    (stroke) =>
      !(stroke.key !== undefined && keys.has(stroke.key)) &&
      !stored.has(strokeIdentity(stroke, stroke.color)),
  );
  return unheld.length === pending.length ? pending : unheld;
}

function strokeIdentity(position: InkPosition, color: string): string {
  return `${color.toLowerCase()} ${writePosition(position)}`;
}

export const publishLiveStroke =
  (liveStroke: LiveStroke): Transition =>
  (state) => ({ ...state, liveStroke });

export const clearLiveStroke: Transition = (state) =>
  state.liveStroke === null ? state : { ...state, liveStroke: null };

export const appendPendingStroke =
  (stroke: PendingStroke): Transition =>
  (state) => ({ ...state, pendingStrokes: [...state.pendingStrokes, stroke] });

export const settlePendingStroke =
  ({ id, key }: { id: number; key: string }): Transition =>
  (state) => ({
    ...state,
    pendingStrokes: unheldStrokes(
      state.pendingStrokes.map((stroke) =>
        stroke.id === id ? { ...stroke, key } : stroke,
      ),
      state.records,
    ),
  });

export const dropPendingStroke =
  (id: number): Transition =>
  (state) => ({
    ...state,
    pendingStrokes: state.pendingStrokes.filter((stroke) => stroke.id !== id),
  });

function heldBy(
  floating: Floating,
  records: readonly AnnotationRecord[],
): Floating {
  const nowOf = (key: string) => presentKey(records, key);
  if (floating.kind === "selected") {
    const now = nowOf(floating.key);
    if (!records.some(({ key }) => key === now)) return NONE;
    return now === floating.key
      ? floating
      : { ...floating, key: now, stack: floating.stack.map(nowOf) };
  }
  if (floating.kind === "group") {
    const keys = floating.keys
      .map(nowOf)
      .filter((key) => records.some((record) => record.key === key));
    if (sameKeys(keys, floating.keys)) return floating;
    if (keys.length > 1) return { kind: "group", keys };
    const [key] = keys;
    return key === undefined
      ? NONE
      : selectedMark(key, undefined, {
          quiet: true,
          commenting: false,
          tagging: false,
        });
  }
  if (floating.kind !== "text-draft") return floating;
  const now = nowOf(floating.key);
  return records.some(({ key }) => key === now) ? NONE : floating;
}

export function textDraftPosition({
  pageIndex,
  fontSize,
  rotation,
  box,
}: TextDraft): TextPosition & { rects: [PdfRect] } {
  return { pageIndex, fontSize, rotation, rects: [box] };
}

export const dropRecord =
  (key: string): Transition =>
  ({
    records,
    mutations,
    unsent,
    commentDrafts,
    tagDrafts,
    floating,
    ...state
  }) => {
    const held = records.filter((record) => record.key !== key);
    const heldMutations = new Map(mutations);
    heldMutations.delete(key);
    return {
      ...state,
      records: held,
      floating: heldBy(floating, held),
      mutations: heldMutations,
      unsent: withDraft(unsent, key, null),
      commentDrafts: withDraft(commentDrafts, key, null),
      tagDrafts: withDraft(tagDrafts, key, null),
    };
  };

export const ingestAnnotationState =
  (key: string, annotation: AnnotationState): Transition =>
  (state) => {
    if (annotation.gone) return dropRecord(key)(state);
    let next = state;
    if (annotation.hidden) {
      const comment = next.commentDrafts.get(key);
      const tags = next.tagDrafts.get(key);
      if (comment && !annotation.textDrafts.comment)
        next = hideCommentDraft(key)(next);
      if (tags && !annotation.tagDraft) next = hideTagDraft(key)(next);
    }
    next = ingestMutation(key, annotation.mutation)(next);
    next = ingestUnsent(key, annotation.unsent)(next);
    next = ingestCommentDraft(key, annotation.textDrafts.comment)(next);
    return ingestTagDraft(key, annotation.tagDraft)(next);
  };

export const ingestMutation =
  (key: string, mutation: MutationState): Transition =>
  (state) => {
    const held = state.mutations;
    if (sameFlat(held.get(key) ?? IDLE, mutation)) return state;
    const mutations = new Map(held);
    if (mutation.kind === "idle") mutations.delete(key);
    else mutations.set(key, mutation);
    return { ...state, mutations };
  };

const ingestUnsent =
  (key: string, unsent: UnsentStatus | null): Transition =>
  (state) =>
    sameFlat(state.unsent.get(key) ?? null, unsent)
      ? state
      : { ...state, unsent: withDraft(state.unsent, key, unsent) };

export const ingestCommentDraft =
  (key: string, draft: TextFieldDraft | null): Transition =>
  (state) => {
    const { commentDrafts } = state;
    if (sameFlat(commentDrafts.get(key) ?? null, draft)) return state;
    return { ...state, commentDrafts: withDraft(commentDrafts, key, draft) };
  };

const ingestTagDraft =
  (key: string, draft: TagDraft | null): Transition =>
  (state) =>
    (state.tagDrafts.get(key) ?? null) === draft
      ? state
      : { ...state, tagDrafts: withDraft(state.tagDrafts, key, draft) };

export const hideCommentDraft =
  (key: string): Transition =>
  (state) => ({
    ...state,
    commentDrafts: withDraft(state.commentDrafts, key, null),
    floating: closedEditor(state.floating, key),
  });

const hideTagDraft =
  (key: string): Transition =>
  (state) => {
    const { tagDrafts, floating } = state;
    return {
      ...state,
      tagDrafts: withDraft(tagDrafts, key, null),
      floating:
        floating.kind === "selected" && floating.key === key && floating.tagging
          ? { ...floating, tagging: false }
          : floating,
    };
  };

function withDraft<T>(
  drafts: ReadonlyMap<string, T>,
  key: string,
  draft: T | null,
): ReadonlyMap<string, T> {
  const next = new Map(drafts);
  if (draft) next.set(key, draft);
  else next.delete(key);
  return next;
}

function closedEditor(floating: Floating, key: string): Floating {
  return floating.kind === "selected" &&
    floating.key === key &&
    floating.commenting
    ? { ...floating, commenting: false }
    : floating;
}

export function selectToolsOffered({
  capability,
  floating,
}: ReaderSurfaceState): boolean {
  return (
    editingOffered(capability) ||
    floating.kind === "text-draft" ||
    (floating.kind === "create" && (floating.commenting || hasWords(floating)))
  );
}

export function selectCreationToolbar({
  armed,
  colors,
  marksVisible,
  capability,
  capabilityAt,
}: ReaderSurfaceState): readonly CreationToolbarControl[] {
  return creationToolbar({
    armed,
    colors,
    marksVisible,
    capability,
    now: capabilityAt,
  });
}

export function selectCapabilityAffordance({
  capability,
  now,
}: ReaderSurfaceState): CapabilityAffordance | null {
  return capability.kind === "authorizing" || capability.kind === "cooldown"
    ? editingCapabilityAffordance(capability, now)
    : null;
}

export interface FloatingHead {
  kind: Floating["kind"];
  key: string | null;
  markId: string | null;
  commenting: boolean;
  tagging: boolean;
}

export function selectFloatingHead({
  floating,
  records,
}: ReaderSurfaceState): FloatingHead {
  const key = floating.kind === "selected" ? floating.key : null;
  const record = records.find((annotation) => annotation.key === key);
  return {
    kind: floating.kind,
    key,
    markId: record ? markIdOf(record) : key,
    commenting: "commenting" in floating && floating.commenting,
    tagging: floating.kind === "selected" && floating.tagging,
  };
}

export function selectCanShowQuestion(
  state: ReaderSurfaceState,
  annotationKey: string,
): boolean {
  const { key, commenting } = selectFloatingHead(state);
  return key === annotationKey && !commenting;
}

export const selectDraft = ({
  floating,
}: ReaderSurfaceState): FloatingDraft | null =>
  floating.kind === "create" || floating.kind === "text-draft"
    ? floating
    : null;

export function selectTextDraft({
  floating,
}: ReaderSurfaceState): TextDraft | null {
  return floating.kind === "text-draft" ? floating : null;
}

export function selectCapture({
  floating,
}: ReaderSurfaceState): Capture | null {
  return floating.kind === "capture" ? floating : null;
}

export function selectSelectedKey({
  floating,
}: ReaderSurfaceState): string | null {
  return floating.kind === "selected" ? floating.key : null;
}

export function selectMarkHandles(state: ReaderSurfaceState): boolean {
  const key = selectSelectedKey(state);
  if (key === null || !editingLive(state.capability)) return false;
  const record = state.records.find((annotation) => annotation.key === key);
  return lockBlock(record?.lock ?? null, "geometry") === null;
}

export function selectSelectedKeys({
  floating,
}: ReaderSurfaceState): readonly string[] {
  if (floating.kind === "selected") return [floating.key];
  return floating.kind === "group" ? floating.keys : [];
}

export function selectAdjust({
  floating,
}: ReaderSurfaceState): Adjustment | null {
  return floating.kind === "selected" ? (floating.adjust ?? null) : null;
}

export function selectSelectedDraft({
  floating,
  commentDrafts,
}: ReaderSurfaceState): TextFieldDraft | null {
  return floating.kind === "selected"
    ? (commentDrafts.get(floating.key) ?? null)
    : null;
}

export function selectSelectedTagDraft({
  floating,
  tagDrafts,
}: ReaderSurfaceState): TagDraft | null {
  return floating.kind === "selected"
    ? (tagDrafts.get(floating.key) ?? null)
    : null;
}

export interface SelectedRowInput extends MarkPopupRowInput {
  commenting: boolean;
}

export function selectSelectedRowInput({
  floating,
  records,
  mutations,
  unsent,
  capability,
  capabilityAt,
  revealsInView,
}: ReaderSurfaceState): SelectedRowInput | null {
  if (floating.kind !== "selected") return null;
  const annotation = records.find(({ key }) => key === floating.key);
  if (!annotation) return null;
  return {
    annotation,
    blocks: annotationBlocks({ annotation, capability, now: capabilityAt }),
    mutation: mutations.get(floating.key) ?? IDLE,
    unsent: unsent.get(floating.key) ?? null,
    stack: { index: floating.index, total: floating.stack.length },
    commenting: floating.commenting,
    tagging: floating.tagging,
    offers: { edits: editingOffered(capability), reveal: revealsInView },
    now: capabilityAt,
  };
}

export interface SelectedRowHead {
  key: string;
  color: string | null;
  stackIndex: number;
  stackTotal: number;
  mutation: MutationState;
  unsent: UnsentStatus | null;
  draft: TextFieldDraft | null;
  comment: string | null;
  tagDraft: TagDraft | null;
}

type SelectedRowTag = Pick<AnnotationTag, "name"> &
  Partial<Pick<AnnotationTag, "type">>;

export function selectSelectedRow(
  state: ReaderSurfaceState,
): readonly (MarkPopupVerb | SelectedRowTag | SelectedRowHead)[] {
  const input = selectSelectedRowInput(state);
  if (!input) return [];
  const { verbs, color } = markPopupRow(input);
  const { tags, tagDetails } = input.annotation;
  return [
    ...verbs,
    ...(tagDetails ?? tags.map((name): SelectedRowTag => ({ name }))),
    {
      key: input.annotation.key,
      color,
      stackIndex: input.stack.index,
      stackTotal: input.stack.total,
      mutation: input.mutation,
      unsent: input.unsent,
      draft: selectSelectedDraft(state),
      comment: input.annotation.comment,
      tagDraft: selectSelectedTagDraft(state),
    },
  ];
}

const CREATE_POPUP_SWATCHES = 4;

export function selectCreateRowInput({
  floating,
  armed,
  colors,
  recentColors,
  capability,
  capabilityAt,
}: ReaderSurfaceState): CreatePopupRowInput | null {
  if (floating.kind !== "create") return null;
  const { tool, color } = floating;
  return {
    armed: tool === selectionToolOf(armed) ? armed : tool,
    colors: { ...colors, [tool]: color },
    swatches: offeredSwatches(recentColors, CREATE_POPUP_SWATCHES),
    capability,
    mutation:
      floating.step === "saving" ? { kind: "pending", write: "create" } : IDLE,
    commenting: floating.commenting,
    now: capabilityAt,
  };
}

export function selectCreateRow(
  state: ReaderSurfaceState,
): readonly Omit<CreatePopupControl, "action" | "cls">[] {
  const input = selectCreateRowInput(state);
  return input
    ? createPopupRow(input).map(
        ({ action: _action, cls: _cls, ...control }) => control,
      )
    : [];
}

export function sameCapability(
  a: EditingCapability,
  b: EditingCapability,
): boolean {
  if (capabilityReason(a) !== capabilityReason(b)) return false;
  return a.kind === "cooldown" && b.kind === "cooldown"
    ? sameDeadline(a.retryAfter, b.retryAfter)
    : true;
}

export function sameFlat<T extends object>(a: T | null, b: T | null): boolean {
  if (a === null || b === null) return a === b;
  const keys = Object.keys(a) as (keyof T)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.is(a[key], b[key]))
  );
}

export function sameFlatList<T extends object>(
  a: readonly T[],
  b: readonly T[],
): boolean {
  return (
    a.length === b.length &&
    a.every((record, index) => sameFlat(record, b[index]!))
  );
}
