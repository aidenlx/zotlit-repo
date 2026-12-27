import type {
  MutationState,
  TextField,
} from "#obsidian/annotation-repository/write.ts";
import { Effect, FiberMap } from "effect";

import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";

import type {
  AnnotationList,
  AnnotationRecord,
  DraftedAnnotation,
  DraftField,
  DraftFields,
  TagDraft,
  TextFieldDraft,
} from "./model.ts";
import {
  DELETED_IN_ZOTERO,
  DRAFT_FIELDS,
  TEXT_FIELD_SPECS,
  indexedID,
  proposedTags,
  proposedText,
  sameText,
  sourceServerID,
} from "./model.ts";
import { pendingWrites, settle } from "./outcomes.ts";
import type { CoreState } from "./state.ts";

import {
  annotationTags,
  isTextField,
  mergeTags,
  noTagChange,
  tagChange,
  TEXT_FIELDS,
} from "#obsidian/annotation-repository/write.ts";

const idFor = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  fields: readonly DraftField[] = DRAFT_FIELDS,
) {
  const serverID =
    (yield* core.localApi.demandSource)?.serverID ??
    fields
      .map((field) => core.draftSources[field].get(annotationKey))
      .find((source) => source !== undefined);
  return serverID ? indexedID(serverID, annotationKey) : null;
});

const draftFor = Effect.fnUntraced(function* <F extends DraftField>(
  core: CoreState,
  field: F,
  annotationKey: string,
): Effect.fn.Return<DraftFields[F] | null> {
  const id = yield* idFor(core, annotationKey, [field]);
  return (id && core.drafts[field].get(id)) || null;
});

function draftsOn(
  core: CoreState,
  annotationKey: string,
): (TextFieldDraft | TagDraft)[] {
  return Object.values(core.drafts).flatMap((drafts) =>
    [...drafts.values()].filter(
      (draft) => draft.annotationKey === annotationKey,
    ),
  );
}

const isDeleted = (core: CoreState, id: string): boolean =>
  (core.drafted.get(id)?.state ?? "in-zotero") !== "in-zotero";

const deletedAnnotation = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
): Effect.fn.Return<DraftedAnnotation | null> {
  const id = yield* idFor(core, annotationKey);
  return id && isDeleted(core, id) ? core.drafted.get(id)! : null;
});

function isUnsaved(core: CoreState, field: DraftField, id: string): boolean {
  if (field === "tags") {
    const tags = core.drafts.tags.get(id);
    return !!tags && !noTagChange(tagChange(tags.baseline, tags.names));
  }
  const draft = core.drafts[field].get(id);
  return !!draft && !sameText(draft.text, draft.baseline);
}

const hasUnsavedWords = (core: CoreState, id: string): boolean =>
  DRAFT_FIELDS.some((field) => isUnsaved(core, field, id));

const deletedWithWords = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
) {
  const id = yield* idFor(core, annotationKey);
  return !!id && isDeleted(core, id) && hasUnsavedWords(core, id);
});

function withUnsavedWords(
  core: CoreState,
  { serverID, lastKnown }: DraftedAnnotation,
): AnnotationRecord {
  const id = indexedID(serverID, lastKnown.key);
  let drawn: AnnotationRecord = { ...lastKnown, version: null, lock: null };
  for (const field of TEXT_FIELDS) {
    const draft = core.drafts[field].get(id);
    if (draft)
      drawn = { ...drawn, ...TEXT_FIELD_SPECS[field].propose(draft.text) };
  }
  const tags = core.drafts.tags.get(id);
  if (!tags) return drawn;
  const change = tagChange(tags.baseline, tags.names);
  return {
    ...drawn,
    ...proposedTags(mergeTags(annotationTags(lastKnown), change)),
  };
}

function setDraft<F extends DraftField>(
  core: CoreState,
  field: F,
  draft: DraftFields[F],
): void {
  const { annotationKey, attachmentKey } = draft;
  const id = indexedID(draft.serverID, annotationKey);
  const hadWords = hasUnsavedWords(core, id);
  core.drafts[field].set(id, draft);
  core.draftSources[field].set(annotationKey, draft.serverID);
  core.publish({ _tag: "annotation-changed", annotationKey });
  if (!hadWords && isDeleted(core, id) && hasUnsavedWords(core, id))
    askAboutDeleted(core, { annotationKey, attachmentKey });
}

function askAboutDeleted(
  core: CoreState,
  annotation: { annotationKey: string; attachmentKey: string },
): void {
  core.publish({
    _tag: "write-conflict",
    ...annotation,
    unsent: DELETED_IN_ZOTERO,
  });
}

function openDraft<F extends DraftField>(
  core: CoreState,
  field: F,
  { draft, record }: { draft: DraftFields[F]; record: AnnotationRecord },
): void {
  const { serverID, annotationKey } = draft;
  const id = indexedID(serverID, annotationKey);
  if (!core.drafted.has(id))
    core.drafted.set(id, { serverID, lastKnown: record, state: "in-zotero" });
  setDraft(core, field, draft);
}

const dropDraft = Effect.fnUntraced(function* (
  core: CoreState,
  field: DraftField,
  draft: TextFieldDraft | TagDraft,
) {
  const id = indexedID(draft.serverID, draft.annotationKey);
  if (!core.drafts[field].delete(id)) return;
  if (isTextField(field)) yield* cancelTextSave(core, field, draft);
  editEnded(core, field, id);
});

function editEnded(core: CoreState, field: DraftField, id: string): void {
  const drafted = core.drafted.get(id);
  if (!drafted) return;
  const { serverID, lastKnown } = drafted;
  const { key: annotationKey, parentKey: attachmentKey } = lastKnown;
  const inUse = (of: DraftField) =>
    core.drafts[of].has(id) || core.openEditors[of].has(id);
  if (!inUse(field) && core.draftSources[field].get(annotationKey) === serverID)
    core.draftSources[field].delete(annotationKey);
  if (isDeleted(core, id))
    core.publish({ _tag: "annotations-changed", attachmentKey });
  if (!DRAFT_FIELDS.some(inUse)) core.drafted.delete(id);
  core.publish({ _tag: "annotation-changed", annotationKey });
}

const dropEdits = Effect.fnUntraced(function* (core: CoreState, id: string) {
  for (const field of DRAFT_FIELDS) {
    const wasOpen = core.openEditors[field].delete(id);
    const draft = core.drafts[field].get(id);
    if (draft) yield* dropDraft(core, field, draft);
    else if (wasOpen) editEnded(core, field, id);
  }
});

const dropDrafts = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
) {
  const id = yield* idFor(core, annotationKey);
  if (id) yield* dropEdits(core, id);
});

function openEditor(
  core: CoreState,
  field: DraftField,
  { serverID, annotationKey }: TextFieldDraft | TagDraft,
): void {
  core.openEditors[field].add(indexedID(serverID, annotationKey));
}

const closeEditor = Effect.fnUntraced(function* (
  core: CoreState,
  field: DraftField,
  annotationKey: string,
) {
  for (const id of core.openEditors[field]) {
    if (core.drafted.get(id)?.lastKnown.key !== annotationKey) continue;
    core.openEditors[field].delete(id);
    const draft = core.drafts[field].get(id);
    if (draft?.state.kind === "editing" && !isUnsaved(core, field, id))
      yield* dropDraft(core, field, draft);
    else editEnded(core, field, id);
  }
});

const leaveDeleted = Effect.fnUntraced(function* (
  core: CoreState,
  field: DraftField,
  annotationKey: string,
) {
  if (yield* deletedWithWords(core, annotationKey)) return;
  if (yield* deletedAnnotation(core, annotationKey))
    yield* closeEditor(core, field, annotationKey);
});

function saveKey(
  field: TextField,
  {
    serverID,
    annotationKey,
  }: Pick<TextFieldDraft, "serverID" | "annotationKey">,
): string {
  return `${field}:${indexedID(serverID, annotationKey)}`;
}

function autosaveDue(
  core: CoreState,
  field: TextField,
  draft: Pick<TextFieldDraft, "serverID" | "annotationKey">,
): boolean {
  const key = saveKey(field, draft);
  return (
    FiberMap.hasUnsafe(core.idleSaves, key) ||
    FiberMap.hasUnsafe(core.burstSaves, key)
  );
}

const cancelTextSave = Effect.fnUntraced(function* (
  core: CoreState,
  field: TextField,
  draft: Pick<TextFieldDraft, "serverID" | "annotationKey">,
) {
  const key = saveKey(field, draft);
  yield* FiberMap.remove(core.idleSaves, key);
  yield* FiberMap.remove(core.burstSaves, key);
});

const reconcileDrafts = Effect.fnUntraced(function* (
  core: CoreState,
  { serverID, attachmentKey }: { serverID: string; attachmentKey: string },
  annotations: readonly AnnotationRecord[],
) {
  const records = new Map(annotations.map((record) => [record.key, record]));
  const completeID = indexedID(serverID, attachmentKey);
  const before = core.completeKeys.get(completeID);
  core.completeKeys.set(completeID, new Set(records.keys()));
  const gone = new Set(
    [
      ...(before ?? []),
      ...Object.values(core.drafts)
        .flatMap((drafts) => [...drafts.values()])
        .filter(
          (draft) =>
            draft.serverID === serverID &&
            draft.attachmentKey === attachmentKey,
        )
        .map((draft) => draft.annotationKey),
    ].filter((key) => !records.has(key)),
  );
  for (const [key, record] of records) {
    core.gone.delete(key);
    settleFound(core, indexedID(serverID, key), record);
  }
  for (const key of gone) {
    core.gone.add(key);
    yield* settleDeleted(core, indexedID(serverID, key));
  }
  for (const field of TEXT_FIELDS) {
    yield* reconcileTextDrafts(core, field, {
      serverID,
      attachmentKey,
      records,
    });
  }
  for (const key of gone) {
    core.outcomes.delete(key);
    core.publish({ _tag: "annotation-changed", annotationKey: key });
  }
});

const settleDeleted = Effect.fnUntraced(function* (
  core: CoreState,
  id: string,
) {
  const drafted = core.drafted.get(id);
  if (!drafted || isDeleted(core, id)) return;
  const { key: annotationKey, parentKey: attachmentKey } = drafted.lastKnown;
  const text = TEXT_FIELDS.flatMap((field) => {
    const draft = core.drafts[field].get(id);
    return draft ? [{ field, draft }] : [];
  });
  const tags = core.drafts.tags.get(id);
  const isOwnDelete = pendingWrites(core, annotationKey).some(
    ({ options }) => options.mutationKey?.[2] === "delete",
  );
  const unsaved = hasUnsavedWords(core, id);
  const open = DRAFT_FIELDS.some((field) => core.openEditors[field].has(id));
  if (isOwnDelete || !(unsaved || open)) return yield* dropEdits(core, id);
  core.drafted.set(id, { ...drafted, state: "deleted" });
  const asked = { state: { kind: "editing" }, manualSave: false } as const;
  for (const { field, draft } of text) {
    yield* cancelTextSave(core, field, draft);
    setDraft(core, field, { ...draft, ...asked });
  }
  if (tags) setDraft(core, "tags", { ...tags, ...asked, held: false });
  yield* Effect.logDebug("Zotero deleted an annotation that is edited").pipe(
    Effect.annotateLogs({ annotationKey, unsaved }),
  );
  if (unsaved) askAboutDeleted(core, { annotationKey, attachmentKey });
});

function settleFound(
  core: CoreState,
  id: string,
  lastKnown: AnnotationRecord,
): void {
  const drafted = core.drafted.get(id);
  if (!drafted) return;
  const isRestored = isDeleted(core, id);
  core.drafted.set(id, { ...drafted, lastKnown, state: "in-zotero" });
  if (!isRestored || !hasUnsavedWords(core, id)) return;
  for (const field of TEXT_FIELDS) {
    const draft = core.drafts[field].get(id);
    if (draft) setDraft(core, field, { ...draft, manualSave: true });
  }
  const tags = core.drafts.tags.get(id);
  if (tags) setDraft(core, "tags", { ...tags, manualSave: true, held: true });
}

const reconcileTextDrafts = Effect.fnUntraced(function* (
  core: CoreState,
  field: TextField,
  {
    serverID,
    attachmentKey,
    records,
  }: {
    serverID: string;
    attachmentKey: string;
    records: ReadonlyMap<string, AnnotationRecord>;
  },
) {
  const drafts = core.drafts[field];
  for (const draft of drafts.values()) {
    if (draft.serverID !== serverID || draft.attachmentKey !== attachmentKey) {
      continue;
    }
    const record = records.get(draft.annotationKey);
    if (!record) continue;
    const fresh = TEXT_FIELD_SPECS[field].valueOf(record) ?? "";
    if (draft.state.kind === "pending") {
      if (
        pendingWrites(core, draft.annotationKey).some(
          (mutation) =>
            mutation.options.mutationKey?.[2] === field &&
            sameText(fresh, proposedText(field, mutation)),
        )
      ) {
        drafts.set(indexedID(serverID, draft.annotationKey), {
          ...draft,
          baseline: fresh,
        });
        core.publish({
          _tag: "annotation-changed",
          annotationKey: draft.annotationKey,
        });
      }
      continue;
    }
    if (sameText(fresh, draft.text)) {
      yield* dropDraft(core, field, draft);
      continue;
    }
    if (sameText(fresh, draft.baseline)) continue;
    if (sameText(draft.text, draft.baseline)) {
      drafts.set(indexedID(serverID, draft.annotationKey), {
        ...draft,
        baseline: fresh,
        text: fresh,
        state: { kind: "editing" },
      });
      core.publish({
        _tag: "annotation-changed",
        annotationKey: draft.annotationKey,
      });
      continue;
    }
    const conflict: MutationState = {
      kind: "conflict",
      conflict: { write: field, attempted: draft.text, fresh },
    };
    settle(core, draft.annotationKey, { write: field, state: conflict });
    drafts.set(indexedID(draft.serverID, draft.annotationKey), {
      ...draft,
      state: { kind: "conflict", fresh },
    });
    core.publish({
      _tag: "annotation-changed",
      annotationKey: draft.annotationKey,
    });
    core.publish({
      _tag: "write-conflict",
      annotationKey: draft.annotationKey,
      attachmentKey,
    });
  }
});

const reconcilePublishedDrafts = Effect.fnUntraced(function* (
  core: CoreState,
  held: Held<AnnotationList> | null,
  { attachmentKey, list }: { attachmentKey: string; list: AnnotationList },
) {
  if (held?.status !== "fresh" || held.value !== list) return;
  const serverID = sourceServerID(list.source);
  if (serverID === null) return;
  yield* reconcileDrafts(core, { serverID, attachmentKey }, list.annotations);
});

export {
  isDeleted,
  deletedAnnotation,
  deletedWithWords,
  openEditor,
  closeEditor,
  leaveDeleted,
  openDraft,
  withUnsavedWords,
  draftFor,
  draftsOn,
  setDraft,
  dropDraft,
  dropDrafts,
  saveKey,
  autosaveDue,
  cancelTextSave,
  reconcileDrafts,
  reconcilePublishedDrafts,
};
