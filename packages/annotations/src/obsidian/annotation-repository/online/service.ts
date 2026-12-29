import type { Announced } from "#core/unsent-annotation/delivery.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { StepHost } from "#obsidian/annotation-repository/core/history-steps.ts";
import type {
  AnnotationRepositoryEvent,
  UnsentStatus,
} from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationHistory } from "#obsidian/annotation-repository/history.ts";
import type {
  MutationState,
  QuestionState,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import {
  Clock,
  Effect,
  Equal,
  FiberSet,
  Layer,
  Option,
  PubSub,
  Stream,
} from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { makeEditors, makeSessions, tagEdits, textEdit } from "./editors.ts";
import { makeGestures } from "./gestures.ts";
import type { RowSource } from "./lists.ts";
import { makeLists } from "./lists.ts";
import { UnsentSender } from "./sender.ts";
import { UnsentAnnotations } from "./unsent-annotations.ts";
import type { PresentZotero } from "./unsent-library.ts";

import { newsOf, statusOf, wordOf } from "#core/unsent-annotation/delivery.ts";
import { questionCountsOf } from "#core/unsent-annotation/question-counts.ts";
import { recordStep } from "#obsidian/annotation-repository/core/history-record.ts";
import {
  canRedo,
  canUndo,
  closeHistory,
  openHistory,
  redo,
  undo,
} from "#obsidian/annotation-repository/core/history-steps.ts";
import { blockedFailure } from "#obsidian/annotation-repository/core/model.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import { writeFailureMessage } from "#obsidian/annotation-repository/write.ts";

export interface AttachmentAccess {
  readonly capabilityOf: (
    attachmentKey: string,
  ) => Effect.Effect<EditingCapability>;
  readonly capability: Effect.Effect<EditingCapability>;
  readonly changes: Stream.Stream<void>;
  /** Asks Zotero again. */
  readonly check: Effect.Effect<void>;
}

export const layerOnlineAnnotationRepository = (options: {
  readonly access: AttachmentAccess;
  readonly rows: RowSource;
  readonly present: Pick<PresentZotero, "target">;
}): Layer.Layer<
  AnnotationRepository,
  never,
  UnsentAnnotations | UnsentSender | Notifier
> =>
  Layer.effect(
    AnnotationRepository,
    makeRepository(options).pipe(withLogCategory("annotation-repository")),
  );

const makeRepository = Effect.fnUntraced(function* ({
  access,
  rows,
  present,
}: Parameters<typeof layerOnlineAnnotationRepository>[0]) {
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
    histories: new Map<string, AnnotationHistory>(),
    steppingAttachments: new Set(),
    steppingWrites: new Set(),
    publish,
  } satisfies Partial<StepHost>;
  const sessions = makeSessions(() => lists.target());
  const working = new Map<string, number>();

  const lists = yield* makeLists({
    source: rows,
    unsent,
    sender,
    publish,
    isEdited: sessions.isOpenAsCurrentKey,
    targetChanged: () => {
      for (const annotationKey of sessions.keys())
        publish({ _tag: "annotation-changed", annotationKey });
    },
    usedWithNoHold: (attachmentKey) =>
      history.histories.has(attachmentKey) ||
      working.has(attachmentKey) ||
      sessions.isOpenOn(attachmentKey),
  });

  const blocked = (attachmentKey: string) =>
    Effect.flatMap(access.capabilityOf(attachmentKey), (capability) =>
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
      const { rows, attachmentKey, shown: record } = found;
      return { target: rows.target, attachmentKey, record };
    }),
    question: gestures.question,
    shown: (annotationKey) =>
      Effect.map(lists.find(annotationKey), (found) => found?.shown ?? null),
    unsent: (annotationKey) => unsentStatus(annotationKey),
    edit: (annotationKey, edits) =>
      Effect.map(
        gestures.edit(annotationKey, edits, { write: "changeTyped" }),
        ({ outcome }) => outcome,
      ),
    store: unsent.storeTyped,
    notStored: (annotationKey) =>
      Effect.map(
        unsent.notStored(lists.target(), annotationKey),
        (failed): WriteFailure | null =>
          failed ? { kind: "not-stored" } : null,
      ),
    answer: gestures.answer,
    recordEdit: (before, record, write) =>
      recordStep(history, before, {
        attachmentKey: record.parentKey,
        applied: { kind: "record", record, write },
      }),
    tagTyping: (annotationKey) =>
      Effect.map(
        gestures.recordAt(annotationKey),
        (at) => at?.record?.tagTyping,
      ),
    typeTag: gestures.typeTag,
    changed: (annotationKey) =>
      publish({ _tag: "annotation-changed", annotationKey }),
    closed: ({ attachmentKey }, annotationKey) => {
      publish({ _tag: "annotations-changed", attachmentKey });
      publish({ _tag: "annotation-changed", annotationKey });
      if (!sessions.isOpen(annotationKey)) lists.letRowGo(annotationKey);
    },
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

  const unsentStatus = Effect.fnUntraced(function* (annotationKey: string) {
    const record = (yield* gestures.recordAt(annotationKey))?.record;
    const state = yield* sender.state;
    return record ? statusOf(record, wordOf(state, record)) : null;
  });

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
    recolor: (annotationKey, color) => gestures.recolor(annotationKey, color),
    writeText: (annotationKey, field, value) =>
      Effect.map(
        gestures.edit(annotationKey, textEdit(field, value)),
        ({ outcome }) => outcome,
      ),
    moveTo: (annotationKey, edit) =>
      gestures.patchGeometry(annotationKey, edit, "pointer"),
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

  yield* forkEach(rows.changes, () => lists.sourceChanged);
  yield* forkEach(access.changes, () =>
    Effect.sync(() => publish({ _tag: "capability-changed" })),
  );
  yield* forkEach(unsent.changes, ({ before, after, typing }) =>
    Effect.sync(() => {
      if (typing) return;
      const { key: annotationKey, attachmentKey } = (after ?? before)!;
      if (before && after && before.key !== after.key) {
        history.histories.get(attachmentKey)?.rename(before.key, after.key);
        sessions.alsoUnder(after.key, before);
      }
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
    const known = yield* present.target;
    const target = Option.getOrElse(known, () => lists.target());
    if (target === null) return;
    const state = yield* sender.state;
    const before = seen;
    seen = new Map(
      (yield* unsent.records)
        .filter((record) => record.target === target)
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
  ): Effect.fn.Return<QuestionState> {
    const asked = yield* gestures.question(annotationKey);
    return asked
      ? { kind: "conflict", conflict: asked.conflict }
      : { kind: "idle" };
  });

  const questionCountsNow = Effect.fnUntraced(function* (
    attachmentKey: string,
  ) {
    const target = yield* lists.rowsOf(attachmentKey).pipe(
      Effect.map((rows) => rows.target),
      Effect.orElseSucceed(() => lists.target()),
    );
    const records = yield* unsent.records;
    const state = yield* sender.state;
    return questionCountsOf({ target, attachmentKey }, records, state);
  });
  const questionCounts = (attachmentKey: string) =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(bus), (subscription) =>
        Stream.concat(
          Stream.succeed({ attachmentKey }),
          filterTag(
            Stream.fromSubscription(subscription),
            "annotations-changed",
          ),
        ),
      ),
    ).pipe(
      Stream.filter((changed) => changed.attachmentKey === attachmentKey),
      Stream.mapEffect(() => questionCountsNow(attachmentKey)),
      Stream.changes,
    );

  const events = Stream.fromPubSub(bus);
  const byTag = <T extends AnnotationRepositoryEvent["_tag"]>(tag: T) =>
    filterTag(events, tag);
  yield* forkEach(byTag("annotations-changed"), () => editors.followZotero);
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
    capabilityFor: access.capabilityOf,
    capability: access.capability,
    probe: access.check,
    mutationFor,
    annotationState: Effect.fnUntraced(function* (annotationKey) {
      const at = yield* gestures.recordAt(annotationKey);
      return {
        mutation: yield* mutationFor(annotationKey),
        unsent: yield* unsentStatus(annotationKey),
        textDrafts: {
          comment: yield* editors.textDraft("comment", annotationKey),
          text: yield* editors.textDraft("text", annotationKey),
        },
        tagDraft: yield* editors.tagDraft(annotationKey),
        hidden: sessions.isOnlyOnOtherTarget(annotationKey),
        gone: sessions.isOpenAsCurrentKey(annotationKey) && !at?.found.shown,
      };
    }),
    questionCounts,
    textDraftFor: editors.textDraft,
    editTextField: editors.editText,
    submitTextField: named("submitTextField", (field, annotationKey) =>
      onAnnotation(annotationKey, editors.submitText(field, annotationKey)),
    ),
    discardTextDraft: editors.discardText,
    retryTextDraft: named("retryTextDraft", (field, annotationKey) =>
      onAnnotation(
        annotationKey,
        editors.answerText(field, annotationKey, "mine"),
      ),
    ),
    keepBothComments: named("keepBothComments", (annotationKey) =>
      onAnnotation(
        annotationKey,
        editors.answerText("comment", annotationKey, "both"),
      ),
    ),
    tagDraftFor: named("tagDraftFor", editors.tagDraft),
    editTags: editors.editTags,
    submitTags: named("submitTags", (annotationKey) =>
      onAnnotation(annotationKey, editors.submitTags(annotationKey)),
    ),
    discardTagDraft: editors.discardTags,
    saveTyped: unsent.storeTyped,
    closeEditor: named("closeEditor", (field, annotationKey) =>
      onAnnotation(annotationKey, editors.closeEditor(field, annotationKey)),
    ),
    closeTagEditor: Effect.fn("AnnotationRepository.closeTagEditor")(
      editors.closeTagEditor,
    ),
    typeTag: editors.typeTag,
    createAnnotation: named(
      "createAnnotation",
      (attachmentKey, draft, create) =>
        asOneGesture(
          attachmentKey,
          gestures.createAnnotation(attachmentKey, draft, create),
        ),
    ),
    typeNewAnnotation: Effect.fnUntraced(
      function* (attachmentKey, annotationKey, draft) {
        yield* asOneGesture(
          attachmentKey,
          gestures.typeNewAnnotation(attachmentKey, annotationKey, draft),
        );
      },
      Effect.catchCause((cause) =>
        Effect.logError("The words of a new annotation were not taken", cause),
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
            Effect.tap(gestures.answer(annotationKey, "zotero", asShown), () =>
              Effect.map(gestures.recordAt(annotationKey), (at) => {
                if (!at?.record) lists.letRowGo(annotationKey);
              }),
            ),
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
    excerptPixelsChanged: rows.excerptPixelsChanged,
    capabilityChanges: byTag("capability-changed").pipe(Stream.as(undefined)),
    sendCondition: sender.condition,
    annotationChanged: byTag("annotation-changed").pipe(
      Stream.map(({ annotationKey }) => annotationKey),
    ),
    historyChanged: byTag("history-changed").pipe(
      Stream.map(({ attachmentKey }) => attachmentKey),
    ),
    writeConflicts: byTag("write-conflict"),
  });
});
