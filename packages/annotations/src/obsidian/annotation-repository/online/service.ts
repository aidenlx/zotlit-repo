import type { Announced } from "#core/unsent-annotation/delivery.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { StepHost } from "#obsidian/annotation-repository/core/history-steps.ts";
import type {
  AnnotationRepositoryEvent,
  UnsentStatus,
} from "#obsidian/annotation-repository/core/model.ts";
import type {
  MutationState,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import { Clock, Effect, Equal, FiberSet, Layer, PubSub, Stream } from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { makeEditors, makeSessions, tagEdits, textEdit } from "./editors.ts";
import { makeGestures } from "./gestures.ts";
import { makeLists } from "./lists.ts";
import { UnsentSender } from "./sender.ts";
import { UnsentAnnotations } from "./unsent-annotations.ts";

import { newsOf, statusOf, wordOf } from "#core/unsent-annotation/delivery.ts";
import { nextStep } from "#core/unsent-annotation/model.ts";
import { lacksPermission } from "#obsidian/annotation-repository/capability.ts";
import { recordStep } from "#obsidian/annotation-repository/core/history-record.ts";
import {
  canRedo,
  canUndo,
  closeHistory,
  openHistory,
  redo,
  undo,
} from "#obsidian/annotation-repository/core/history-steps.ts";
import { blockedFailure } from "#obsidian/annotation-repository/core/writes.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import {
  IDLE,
  writeFailureMessage,
} from "#obsidian/annotation-repository/write.ts";

/** What Zotero lets this account change, by its last answer. */
export interface OnlineEditAccess {
  capabilityOf(groupID: number | null): Effect.Effect<EditingCapability>;
  readonly changes: Stream.Stream<void>;
  /** Asks Zotero again. */
  readonly check: Effect.Effect<void>;
}

export const layerOnlineAnnotationRepository = (options: {
  readonly access: OnlineEditAccess;
}): Layer.Layer<
  AnnotationRepository,
  never,
  UnsentAnnotations | UnsentSender | ZoteroReads | Notifier
> =>
  Layer.effect(
    AnnotationRepository,
    makeRepository(options.access).pipe(
      withLogCategory("annotation-repository"),
    ),
  );

const makeRepository = Effect.fnUntraced(function* (access: OnlineEditAccess) {
  const reads = yield* ZoteroReads;
  const unsent = yield* UnsentAnnotations;
  const sender = yield* UnsentSender;
  const notifier = yield* Notifier;
  const bus = yield* PubSub.unbounded<AnnotationRepositoryEvent>();
  yield* Effect.addFinalizer(() => PubSub.shutdown(bus));
  const publish = (event: AnnotationRepositoryEvent) => {
    void PubSub.publishUnsafe(bus, event);
  };
  const fibers = yield* FiberSet.make();
  const history = {
    histories: new Map(),
    steppingAttachments: new Set(),
    steppingWrites: new Set(),
    publish,
  } satisfies Partial<StepHost>;
  const sessions = makeSessions();
  const working = new Map<string, number>();

  const lists = yield* makeLists({
    reads,
    unsent,
    sender,
    publish,
    usedWithNoHold: (attachmentKey) =>
      history.histories.has(attachmentKey) ||
      working.has(attachmentKey) ||
      sessions.isOpenOn(attachmentKey),
  });

  const settled = new Map<number | null, EditingCapability>();
  const capabilityOf = Effect.fnUntraced(function* (groupID: number | null) {
    const told = yield* access.capabilityOf(groupID);
    const now = storedBeforeAsking(told);
    if (now.kind !== "read-only" || now.reason !== "probing") {
      settled.set(groupID, now);
      return now;
    }
    return (
      settled.get(groupID) ?? ((yield* anyWaitsIn(groupID)) ? WRITABLE : now)
    );
  });
  const anyWaitsIn = Effect.fnUntraced(function* (groupID: number | null) {
    return (yield* unsent.records).some(
      (record) =>
        record.userID === lists.account() &&
        nextStep(record) !== null &&
        parseIndexedKey(record.attachmentKey)?.groupID === groupID,
    );
  });
  const capabilityFor = (attachmentKey: string) =>
    capabilityOf(parseIndexedKey(attachmentKey)?.groupID ?? null);
  const blocked = (attachmentKey: string) =>
    Effect.flatMap(capabilityFor(attachmentKey), (capability) =>
      blockedFailure(capability),
    );

  const tellShortened = Effect.suspend(() =>
    Effect.asVoid(notifier.show(m.annot_view_text_shortened())),
  );
  const tellFailure = (outcome: MutationState) =>
    outcome.kind === "failed"
      ? Effect.flatMap(Clock.currentTimeMillis, (epochMilliseconds) =>
          Effect.asVoid(
            notifier.show(
              writeFailureMessage(outcome.failure, { epochMilliseconds }),
            ),
          ),
        )
      : Effect.void;

  const gestures = makeGestures({
    lists,
    unsent,
    sender,
    history,
    blocked,
    tellShortened,
  });

  const editors = yield* makeEditors(sessions, {
    editable: Effect.fnUntraced(function* (annotationKey, verb) {
      const found = yield* lists.find(annotationKey);
      if (!found?.shown || (yield* gestures.refusal(found, verb))) return null;
      return { attachmentKey: found.attachmentKey, record: found.shown };
    }),
    question: gestures.question,
    shown: (annotationKey) =>
      Effect.map(lists.find(annotationKey), (found) => found?.shown ?? null),
    edit: (annotationKey, edits) =>
      Effect.map(
        gestures.edit(annotationKey, edits, { write: "changeTyped" }),
        ({ outcome }) => outcome,
      ),
    store: unsent.storeTyped,
    notStored: (annotationKey) =>
      Effect.map(
        unsent.notStored(lists.account(), annotationKey),
        (failed): WriteFailure | null =>
          failed ? { kind: "not-stored" } : null,
      ),
    answer: gestures.answer,
    recordEdit: (before, record, write) =>
      recordStep(history, before, {
        attachmentKey: record.parentKey,
        applied: { kind: "record", record, write },
      }),
    changed: (annotationKey) =>
      publish({ _tag: "annotation-changed", annotationKey }),
    tellShortened,
    tellFailure,
  });

  const asOneGesture = <A, E>(
    attachmentKey: string,
    work: Effect.Effect<A, E>,
  ) =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        working.set(attachmentKey, (working.get(attachmentKey) ?? 0) + 1),
      ),
      () => work,
      () =>
        Effect.suspend(() => {
          const left = (working.get(attachmentKey) ?? 1) - 1;
          if (left > 0) working.set(attachmentKey, left);
          else working.delete(attachmentKey);
          return lists.letGo(attachmentKey);
        }),
    ).pipe(Effect.uninterruptible);
  const onAnnotation = <A, E>(
    annotationKey: string,
    work: Effect.Effect<A, E>,
  ) =>
    Effect.flatMap(lists.find(annotationKey), (found) =>
      found ? asOneGesture(found.attachmentKey, work) : work,
    );

  const shownRecord = (annotationKey: string) =>
    Effect.map(lists.find(annotationKey), (found) => found?.shown ?? undefined);
  const steps: StepHost = {
    ...history,
    savePending: (attachmentKey) => working.has(attachmentKey),
    beingEdited: (annotationKey) =>
      Effect.sync(() => sessions.isOpen(annotationKey)),
    blocked,
    locked: Effect.fnUntraced(function* (annotationKeys, kind) {
      for (const annotationKey of annotationKeys) {
        const found = yield* lists.find(annotationKey);
        const refused =
          found &&
          (yield* gestures.refusal(
            found,
            kind === "existence" ? "delete" : kind,
          ));
        if (refused?.kind === "locked") return refused.reason;
      }
      return null;
    }),
    // A delete that Zotero did not take shows the mark, and an undo ends it.
    held: (annotationKey) =>
      Effect.map(gestures.recordAt(annotationKey), (at) =>
        at?.record?.wish.kind === "delete"
          ? undefined
          : (at?.found.shown ?? undefined),
      ),
    settled: shownRecord,
    recolor: (annotationKey, color) =>
      conflictAsStored(gestures.recolor(annotationKey, color)),
    writeText: (annotationKey, field, value) =>
      conflictAsStored(
        Effect.map(
          gestures.edit(annotationKey, textEdit(field, value)),
          ({ outcome }) => outcome,
        ),
      ),
    moveTo: (annotationKey, edit) =>
      conflictAsStored(gestures.patchGeometry(annotationKey, edit, "pointer")),
    changeTags: (annotationKey, change) =>
      Effect.map(
        gestures.edit(annotationKey, tagEdits(change)),
        ({ outcome, before }) => ({ outcome, sent: before ?? undefined }),
      ),
    erase: gestures.erase,
    restore: gestures.restore,
    discard: (annotationKey) =>
      Effect.asVoid(gestures.answer(annotationKey, "zotero")),
  };

  yield* forkEach(changed(reads), () => lists.replicaChanged);
  yield* forkEach(access.changes, () =>
    Effect.sync(() => publish({ _tag: "capability-changed" })),
  );
  yield* forkEach(unsent.changes, ({ before, after, typing }) =>
    Effect.sync(() => {
      if (typing) return;
      const { key: annotationKey, attachmentKey } = (after ?? before)!;
      publish({ _tag: "annotations-changed", attachmentKey });
      publish({ _tag: "annotation-changed", annotationKey });
    }),
  );

  let seen: ReadonlyMap<
    string,
    { readonly record: UnsentAnnotation; readonly status: UnsentStatus | null }
  > | null = null;
  let announced: Announced = new Map();
  /** The first look tells nothing: the notice of the start names what waited. */
  const followStatuses = Effect.gen(function* () {
    const state = yield* sender.state;
    const { access: told } = state.answer;
    const userID = told.kind === "known" ? told.access.userID : lists.account();
    if (userID === null) return;
    const before = seen;
    seen = new Map(
      (yield* unsent.records)
        .filter((record) => record.userID === userID)
        .map((record) => {
          const status = statusOf(record, wordOf(state, record));
          return [record.key, { record, status }];
        }),
    );
    const statuses = new Map(
      [...seen].flatMap(([key, { status }]) => (status ? [[key, status]] : [])),
    );
    const news = newsOf(announced, statuses);
    announced = news.announced;
    if (!before) return;
    for (const [annotationKey, { record, status }] of seen) {
      const { attachmentKey } = record;
      const last = before.get(annotationKey);
      // A changed record gives its own event.
      if (last?.record === record && !Equal.equals(last.status, status)) {
        publish({ _tag: "annotations-changed", attachmentKey });
        publish({ _tag: "annotation-changed", annotationKey });
      }
      if (status && news.tell.includes(annotationKey))
        publish({
          _tag: "write-conflict",
          annotationKey,
          attachmentKey,
          unsent: status,
        });
    }
  });
  yield* Effect.ignore(unsent.loaded).pipe(
    Effect.andThen(
      Stream.runForEach(
        Stream.merge(sender.changes, unsent.changes),
        () => followStatuses,
      ),
    ),
    Effect.forkScoped,
  );

  const mutationFor = Effect.fnUntraced(function* (
    annotationKey: string,
  ): Effect.fn.Return<MutationState> {
    const asked = yield* gestures.question(annotationKey);
    return asked ? { kind: "conflict", conflict: asked.conflict } : IDLE;
  });

  const events = Stream.fromPubSub(bus);
  const byTag = <T extends AnnotationRepositoryEvent["_tag"]>(tag: T) =>
    filterTag(events, tag);
  const named = <A extends unknown[], B, E>(
    name: string,
    run: (...args: A) => Effect.Effect<B, E>,
  ) =>
    Effect.fn(`AnnotationRepository.${name}`)((...args: A) =>
      run(...args).pipe(withLogCategory("annotation-repository")),
    );

  return AnnotationRepository.of({
    read: named("read", lists.read),
    hold: lists.hold,
    refresh: named("refresh", lists.refresh),
    peek: lists.peek,
    capabilityFor,
    capability: capabilityOf(null),
    probe: access.check,
    mutationFor,
    annotationState: Effect.fnUntraced(function* (annotationKey) {
      const at = yield* gestures.recordAt(annotationKey);
      const state = yield* sender.state;
      return {
        mutation: yield* mutationFor(annotationKey),
        unsent: at?.record
          ? statusOf(at.record, wordOf(state, at.record))
          : null,
        textDrafts: {
          comment: yield* editors.textDraft("comment", annotationKey),
          text: yield* editors.textDraft("text", annotationKey),
        },
        tagDraft: yield* editors.tagDraft(annotationKey),
        hidden: false,
        gone: sessions.isOpen(annotationKey) && !at?.found.shown,
      };
    }),
    textDraftFor: editors.textDraft,
    editTextField: editors.editText,
    submitTextField: named("submitTextField", (field, annotationKey) =>
      onAnnotation(annotationKey, editors.submitText(field, annotationKey)),
    ),
    discardTextDraft: editors.discardText,
    retryTextDraft: named("retryTextDraft", (field, annotationKey) =>
      onAnnotation(annotationKey, editors.retryText(field, annotationKey)),
    ),
    tagDraftFor: named("tagDraftFor", editors.tagDraft),
    editTags: editors.editTags,
    submitTags: named("submitTags", (annotationKey) =>
      onAnnotation(annotationKey, editors.submitTags(annotationKey)),
    ),
    discardTagDraft: editors.discardTags,
    createAnnotation: named(
      "createAnnotation",
      (attachmentKey, draft, create) =>
        asOneGesture(
          attachmentKey,
          gestures.createAnnotation(attachmentKey, draft, create?.group),
        ),
    ),
    patchColor: named("patchColor", (annotationKey, color) =>
      onAnnotation(annotationKey, gestures.recolor(annotationKey, color)),
    ),
    patchColors: named("patchColors", (annotationKeys, color) =>
      onAnnotation(
        annotationKeys[0] ?? "",
        gestures.recolorGroup(annotationKeys, color),
      ),
    ),
    patchComment: named("patchComment", (annotationKey, comment) =>
      onAnnotation(
        annotationKey,
        gestures.patchComment(annotationKey, comment),
      ),
    ),
    patchGeometry: named("patchGeometry", (annotationKey, edit, input) =>
      onAnnotation(
        annotationKey,
        gestures.patchGeometry(annotationKey, edit, input),
      ),
    ),
    deleteAnnotation: named("deleteAnnotation", (annotationKey) =>
      onAnnotation(
        annotationKey,
        Effect.andThen(
          editors.storeAndClose(annotationKey),
          gestures.erase(annotationKey),
        ),
      ),
    ),
    deleteAnnotations: named("deleteAnnotations", (annotationKeys) =>
      onAnnotation(
        annotationKeys[0] ?? "",
        Effect.andThen(
          Effect.forEach(annotationKeys, (key) => editors.storeAndClose(key), {
            concurrency: 1,
          }),
          gestures.eraseGroup(annotationKeys),
        ),
      ),
    ),
    retryWrite: named("retryWrite", (annotationKey) =>
      onAnnotation(annotationKey, gestures.answer(annotationKey, "mine")),
    ),
    discardConflict: named("discardConflict", (annotationKey, asShown) =>
      FiberSet.run(
        fibers,
        Effect.flatMap(
          onAnnotation(
            annotationKey,
            gestures.answer(annotationKey, "zotero", asShown),
          ),
          (outcome) => tellFailure(outcome),
        ),
      ).pipe(Effect.asVoid),
    ),
    openHistory: named("openHistory", (attachmentKey) =>
      openHistory(steps, attachmentKey),
    ),
    closeHistory: named("closeHistory", (attachmentKey) =>
      Effect.andThen(
        closeHistory(steps, attachmentKey),
        lists.letGo(attachmentKey),
      ),
    ),
    canUndo: named("canUndo", (attachmentKey) => canUndo(steps, attachmentKey)),
    canRedo: named("canRedo", (attachmentKey) => canRedo(steps, attachmentKey)),
    undo: named("undo", (attachmentKey) => undo(steps, attachmentKey)),
    redo: named("redo", (attachmentKey) => redo(steps, attachmentKey)),
    annotationsChanged: byTag("annotations-changed").pipe(
      Stream.map(({ attachmentKey }) => attachmentKey),
    ),
    excerptPixelsChanged: Stream.never,
    capabilityChanges: byTag("capability-changed").pipe(Stream.as(undefined)),
    annotationChanged: byTag("annotation-changed").pipe(
      Stream.map(({ annotationKey }) => annotationKey),
    ),
    historyChanged: byTag("history-changed").pipe(
      Stream.map(({ attachmentKey }) => attachmentKey),
    ),
    writeConflicts: byTag("write-conflict"),
  });
});

const conflictAsStored = (write: Effect.Effect<MutationState>) =>
  Effect.map(write, (outcome) =>
    outcome.kind === "conflict" ? IDLE : outcome,
  );

const WRITABLE: EditingCapability = { kind: "writable" };

const storedBeforeAsking = (told: EditingCapability): EditingCapability =>
  lacksPermission(told) ? WRITABLE : told;
