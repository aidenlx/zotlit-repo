import type { Choice, UnitEdit } from "#core/unsent-annotation/gestures.ts";
import type { UnitFields } from "#core/unsent-annotation/model.ts";
import type {
  AnnotationRecord,
  TagDraft,
  TextFieldDraft,
} from "#obsidian/annotation-repository/core/model.ts";
import type {
  AnnotationTag,
  MutationState,
  TagChange,
  TextField,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import { Effect, FiberMap, FiberSet, Semaphore } from "effect";

import type { Question } from "./questions.ts";
import type { AcceptedText } from "./units.ts";
import { markOf, markUnit, acceptedText, tagUnit } from "./units.ts";

import { valueOf } from "#core/unsent-annotation/model.ts";
import {
  annotationTags,
  IDLE,
  MANUAL_TAG_TYPE,
  mergeTags,
  noTagChange,
  tagChange,
} from "#obsidian/annotation-repository/write.ts";

export const ONLINE_SERVER = "zotero-web-api";

const STORE_DELAY = "500 millis";

type EditsOf = (shown: UnitFields) => readonly UnitEdit[];

interface Session<V> {
  readonly annotationKey: string;
  readonly attachmentKey: string;
  readonly baseline: V;
  value: V;
  stored: V;
  failure: WriteFailure | null;
}

type TextSession = Session<string>;
interface TagSession extends Session<readonly string[]> {
  readonly baselineTags: readonly AnnotationTag[];
}

export interface EditorHost {
  /** The record that an editor can open on, or `null` when it must stay closed. */
  editable(
    annotationKey: string,
    verb: TextField | "tags",
  ): Effect.Effect<{
    readonly attachmentKey: string;
    readonly record: AnnotationRecord;
  } | null>;
  question(annotationKey: string): Effect.Effect<Question | null>;
  shown(annotationKey: string): Effect.Effect<AnnotationRecord | null>;
  edit(annotationKey: string, edits: EditsOf): Effect.Effect<MutationState>;
  answer(annotationKey: string, choice: Choice): Effect.Effect<MutationState>;
  recordEdit(
    before: AnnotationRecord,
    after: AnnotationRecord,
    write: TextField | "tags",
  ): Effect.Effect<void>;
  changed(annotationKey: string): void;
  readonly tellShortened: Effect.Effect<void>;
  tellFailure(outcome: MutationState): Effect.Effect<void>;
}

const textOf = ({ conflict }: Question, field: TextField) =>
  conflict.write !== "geometry" && conflict.write === field ? conflict : null;

const STORED_AS = {
  comment: "comment",
  text: "quote",
} satisfies Record<TextField, AcceptedText>;

function textEdits(field: TextField, from: string, to: string): EditsOf {
  if (field === "comment")
    return () => [{ unit: "comment", from: from || null, to: to || null }];
  return (shown) => {
    const mark = markOf(shown);
    return [
      {
        unit: "mark",
        from: markUnit({ ...mark, text: from }),
        to: markUnit({ ...mark, text: to }),
      },
    ];
  };
}

export const textEdit =
  (field: TextField, to: string): EditsOf =>
  (shown) =>
    textEdits(
      field,
      field === "comment" ? (shown.comment ?? "") : markOf(shown).text,
      to,
    )(shown);

export const tagEdits =
  ({ added, removed }: TagChange<string | AnnotationTag>): EditsOf =>
  (shown) => {
    const edit = (name: string, to: string | null): UnitEdit => ({
      unit: tagUnit(name),
      from: valueOf(shown, tagUnit(name)),
      to,
    });
    const now = (name: string) => valueOf(shown, tagUnit(name));
    return [
      ...removed.map((tag) =>
        edit(typeof tag === "string" ? tag : tag.name, null),
      ),
      ...added.map((tag) =>
        typeof tag === "string"
          ? edit(tag, now(tag) ?? String(MANUAL_TAG_TYPE))
          : edit(tag.name, now(tag.name) ?? String(tag.type)),
      ),
    ];
  };

function typedTagChange(
  { baselineTags }: TagSession,
  before: readonly string[],
  after: readonly string[],
): TagChange<string | AnnotationTag> {
  const { added, removed } = tagChange(before, after);
  return {
    added: added.map(
      (name) => baselineTags.find((tag) => tag.name === name) ?? name,
    ),
    removed,
  };
}

/** The record before and after a text session, for its history step. */
export const textSessionEdit = <R extends Pick<AnnotationRecord, TextField>>(
  field: TextField,
  { baseline, stored }: Pick<TextSession, "baseline" | "stored">,
  shown: R,
): { readonly before: R; readonly after: R } => ({
  before: { ...shown, [field]: baseline || null },
  after: { ...shown, [field]: stored || null },
});

export type Sessions = ReturnType<typeof makeSessions>;

export function makeSessions() {
  const texts = {
    comment: new Map<string, TextSession>(),
    text: new Map<string, TextSession>(),
  };
  const tags = new Map<string, TagSession>();
  const all = () => [texts.comment, texts.text, tags];
  return {
    texts,
    tags,
    isOpen: (annotationKey: string) =>
      all().some((sessions) => sessions.has(annotationKey)),
    isOpenOn: (attachmentKey: string) =>
      all().some((sessions) =>
        [...sessions.values()].some(
          (session) => session.attachmentKey === attachmentKey,
        ),
      ),
  };
}

export const makeEditors = Effect.fnUntraced(function* (
  { texts, tags }: Sessions,
  host: EditorHost,
) {
  const fibers = yield* FiberSet.make();
  const timers = yield* FiberMap.make<string>();
  const oneAtATime = yield* Semaphore.make(1);

  const storeText = Effect.fnUntraced(function* (
    field: TextField,
    session: TextSession,
  ) {
    const typed = session.value;
    const { text, cut } = acceptedText(STORED_AS[field], typed);
    if (text === session.stored) return;
    const outcome = yield* host.edit(
      session.annotationKey,
      textEdits(field, session.stored, text),
    );
    session.failure = outcome.kind === "failed" ? outcome.failure : null;
    if (outcome.kind === "failed") return;
    session.stored = text;
    if (cut && session.value === typed) session.value = text;
    if (cut) yield* host.tellShortened;
  }, oneAtATime.withPermits(1));

  const storeTags = Effect.fnUntraced(function* (session: TagSession) {
    const names = session.value;
    const cleaned = names.map((name) => acceptedText("tag", name));
    const wanted = cleaned.map(({ text }) => text).filter((name) => name);
    const change = typedTagChange(session, session.stored, [
      ...new Set(wanted),
    ]);
    if (noTagChange(change)) return;
    const outcome = yield* host.edit(session.annotationKey, tagEdits(change));
    session.failure = outcome.kind === "failed" ? outcome.failure : null;
    if (outcome.kind === "failed") return;
    session.stored = wanted;
    if (cleaned.some(({ cut }) => cut)) yield* host.tellShortened;
  }, oneAtATime.withPermits(1));

  const inBackground = (key: string, work: Effect.Effect<void>) =>
    FiberSet.run(
      fibers,
      Effect.andThen(
        work,
        Effect.sync(() => host.changed(key)),
      ),
    );

  const draftState = (
    failure: WriteFailure | null,
  ): { kind: "editing" } | { kind: "failed"; failure: WriteFailure } =>
    failure ? { kind: "failed", failure } : { kind: "editing" };

  const textDraft = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ): Effect.fn.Return<TextFieldDraft | null> {
    const session = texts[field].get(annotationKey);
    const question = yield* host.question(annotationKey);
    const conflict = question && textOf(question, field);
    if (!session && !conflict) return null;
    const record = session ? null : yield* host.shown(annotationKey);
    const attachmentKey = session?.attachmentKey ?? record?.parentKey;
    if (attachmentKey === undefined) return null;
    const fresh = conflict?.fresh ?? "";
    return {
      annotationKey,
      attachmentKey,
      serverID: ONLINE_SERVER,
      baseline: session?.baseline ?? fresh,
      text: session?.value ?? conflict?.attempted ?? "",
      state: conflict
        ? { kind: "conflict", fresh }
        : draftState(session?.failure ?? null),
      ...(session?.failure && { manualSave: true }),
    };
  });

  const editText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
    text?: string,
  ): Effect.fn.Return<TextFieldDraft | null> {
    let session = texts[field].get(annotationKey);
    if (!session) {
      const held = yield* host.editable(annotationKey, field);
      if (!held) return yield* textDraft(field, annotationKey);
      const baseline = held.record[field] ?? "";
      session = {
        annotationKey,
        attachmentKey: held.attachmentKey,
        baseline,
        value: baseline,
        stored: baseline,
        failure: null,
      };
      texts[field].set(annotationKey, session);
    }
    if (text !== undefined && text !== session.value) {
      session.value = text;
      session.failure = null;
      yield* FiberMap.run(
        timers,
        `${field}:${annotationKey}`,
        Effect.andThen(
          Effect.sleep(STORE_DELAY),
          inBackground(annotationKey, storeText(field, session)),
        ),
        { onlyIfMissing: true },
      );
    }
    host.changed(annotationKey);
    return yield* textDraft(field, annotationKey);
  });

  const closeText = (field: TextField, session: TextSession) =>
    Effect.gen(function* () {
      yield* FiberMap.remove(timers, `${field}:${session.annotationKey}`);
      texts[field].delete(session.annotationKey);
      host.changed(session.annotationKey);
    });

  const submitText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ): Effect.fn.Return<MutationState> {
    const session = texts[field].get(annotationKey);
    if (!session) return IDLE;
    yield* storeText(field, session);
    if (session.failure) {
      host.changed(annotationKey);
      return { kind: "failed", failure: session.failure };
    }
    const question = yield* host.question(annotationKey);
    if (question && textOf(question, field)) {
      yield* closeText(field, session);
      return { kind: "conflict", conflict: question.conflict };
    }
    const shown = yield* host.shown(annotationKey);
    if (shown && session.stored !== session.baseline) {
      const { before, after } = textSessionEdit(field, session, shown);
      yield* host.recordEdit(before, after, field);
    }
    yield* closeText(field, session);
    return IDLE;
  });

  const retryText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ): Effect.fn.Return<MutationState> {
    const session = texts[field].get(annotationKey);
    if (session) yield* storeText(field, session);
    if (session?.failure) {
      host.changed(annotationKey);
      return { kind: "failed", failure: session.failure };
    }
    const question = yield* host.question(annotationKey);
    if (!question || !textOf(question, field))
      return yield* submitText(field, annotationKey);
    const outcome = yield* host.answer(annotationKey, "mine");
    if (session && outcome.kind !== "failed") yield* closeText(field, session);
    return outcome;
  });

  const discardText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ) {
    const session = texts[field].get(annotationKey);
    if (session) yield* closeText(field, session);
    yield* inBackground(
      annotationKey,
      Effect.gen(function* () {
        const question = yield* host.question(annotationKey);
        if (question && textOf(question, field))
          return yield* host.answer(annotationKey, "zotero");
        if (!session || session.stored === session.baseline) return IDLE;
        return yield* host.edit(
          annotationKey,
          textEdits(field, session.stored, session.baseline),
        );
      }).pipe(
        oneAtATime.withPermits(1),
        Effect.flatMap((outcome) => host.tellFailure(outcome)),
      ),
    );
  });

  const tagDraft = (annotationKey: string): TagDraft | null => {
    const session = tags.get(annotationKey);
    return session
      ? {
          annotationKey,
          attachmentKey: session.attachmentKey,
          serverID: ONLINE_SERVER,
          baseline: session.baseline,
          names: session.value,
          state: draftState(session.failure),
          ...(session.failure && { manualSave: true, held: true }),
        }
      : null;
  };

  const editTags = Effect.fnUntraced(function* (
    annotationKey: string,
    names?: readonly string[],
  ): Effect.fn.Return<TagDraft | null> {
    let session = tags.get(annotationKey);
    if (!session) {
      const held = yield* host.editable(annotationKey, "tags");
      if (!held) return null;
      const { attachmentKey, record } = held;
      session = {
        annotationKey,
        attachmentKey,
        baseline: record.tags,
        baselineTags: annotationTags(record),
        value: record.tags,
        stored: record.tags,
        failure: null,
      };
      tags.set(annotationKey, session);
    }
    if (names !== undefined) {
      session.value = names;
      yield* inBackground(annotationKey, storeTags(session));
    }
    host.changed(annotationKey);
    return tagDraft(annotationKey);
  });

  const closeTags = (annotationKey: string) => {
    tags.delete(annotationKey);
    host.changed(annotationKey);
  };

  const submitTags = Effect.fnUntraced(function* (
    annotationKey: string,
  ): Effect.fn.Return<MutationState> {
    const session = tags.get(annotationKey);
    if (!session) return IDLE;
    yield* storeTags(session);
    if (session.failure) {
      host.changed(annotationKey);
      return { kind: "failed", failure: session.failure };
    }
    const after = yield* host.shown(annotationKey);
    const undone = typedTagChange(session, session.stored, session.baseline);
    if (after && !noTagChange(undone)) {
      const tagDetails = mergeTags(after.tagDetails ?? [], undone);
      yield* host.recordEdit(
        { ...after, tagDetails, tags: tagDetails.map(({ name }) => name) },
        after,
        "tags",
      );
    }
    closeTags(annotationKey);
    return IDLE;
  });

  const discardTags = Effect.fnUntraced(function* (annotationKey: string) {
    const session = tags.get(annotationKey);
    if (!session) return;
    closeTags(annotationKey);
    yield* inBackground(
      annotationKey,
      Effect.suspend(() => {
        const change = typedTagChange(
          session,
          session.stored,
          session.baseline,
        );
        return noTagChange(change)
          ? Effect.succeed(IDLE)
          : host.edit(annotationKey, tagEdits(change));
      }).pipe(
        oneAtATime.withPermits(1),
        Effect.flatMap((outcome) => host.tellFailure(outcome)),
      ),
    );
  });

  const storeAll = (annotationKey?: string) =>
    Effect.gen(function* () {
      for (const field of ["comment", "text"] as const)
        for (const session of texts[field].values())
          if (!annotationKey || session.annotationKey === annotationKey)
            yield* storeText(field, session);
      for (const session of tags.values())
        if (!annotationKey || session.annotationKey === annotationKey)
          yield* storeTags(session);
    });
  yield* Effect.addFinalizer(() => storeAll());

  return {
    textDraft,
    editText,
    submitText,
    retryText,
    discardText,
    tagDraft,
    editTags,
    submitTags,
    discardTags,
    storeAndClose: Effect.fnUntraced(function* (annotationKey: string) {
      yield* storeAll(annotationKey);
      for (const field of ["comment", "text"] as const) {
        const session = texts[field].get(annotationKey);
        if (session && !session.failure) yield* closeText(field, session);
      }
      if (!tags.get(annotationKey)?.failure) closeTags(annotationKey);
    }),
  };
});
