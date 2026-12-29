import type { UnitEdit } from "#core/unsent-annotation/gestures.ts";
import type {
  Target,
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type {
  AnnotationRecord,
  ClosedEdit,
  TagDraft,
  TextFieldDraft,
  UnsentStatus,
} from "#obsidian/annotation-repository/core/model.ts";
import type {
  AnnotationTag,
  MutationState,
  TagChange,
  TextField,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import { Effect, FiberSet } from "effect";

import type { Answer } from "./gestures.ts";
import type { Question } from "./questions.ts";
import { tagUnit } from "./units.ts";

import { markOf, markUnit } from "#core/unsent-annotation/mark.ts";
import { valueOf } from "#core/unsent-annotation/model.ts";
import { storedForm } from "#core/unsent-annotation/stored-form.ts";
import {
  annotationTags,
  IDLE,
  MANUAL_TAG_TYPE,
  mergeTags,
  noTagChange,
  tagChange,
  TEXT_FIELDS,
} from "#obsidian/annotation-repository/write.ts";

type EditsOf = (shown: UnitFields) => readonly UnitEdit[];

interface Session<V> {
  readonly target: Target;
  annotationKey: string;
  readonly attachmentKey: string;
  baseline: V;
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
    readonly target: Target;
    readonly attachmentKey: string;
    readonly record: AnnotationRecord;
  } | null>;
  question(annotationKey: string): Effect.Effect<Question | null>;
  shown(annotationKey: string): Effect.Effect<AnnotationRecord | null>;
  unsent(annotationKey: string): Effect.Effect<UnsentStatus | null>;
  edit(annotationKey: string, edits: EditsOf): Effect.Effect<MutationState>;
  readonly store: Effect.Effect<void>;
  notStored(annotationKey: string): Effect.Effect<WriteFailure | null>;
  answer(annotationKey: string, choice: Answer): Effect.Effect<MutationState>;
  recordEdit(
    before: AnnotationRecord,
    after: AnnotationRecord,
    write: TextField | "tags",
  ): Effect.Effect<void>;
  tagTyping(annotationKey: string): Effect.Effect<string | undefined>;
  typeTag(annotationKey: string, text: string): Effect.Effect<unknown>;
  changed(annotationKey: string): void;
  closed(
    session: Pick<Session<unknown>, "attachmentKey">,
    annotationKey: string,
  ): void;
  tellFailure(outcome: MutationState): Effect.Effect<void>;
}

const textOf = ({ conflict }: Question, field: TextField) =>
  conflict.write !== "geometry" && conflict.write === field ? conflict : null;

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

export const textSessionEdit = <R extends Pick<AnnotationRecord, TextField>>(
  field: TextField,
  { baseline, stored }: Pick<TextSession, "baseline" | "stored">,
  shown: R,
): { readonly before: R; readonly after: R } => ({
  before: { ...shown, [field]: baseline || null },
  after: { ...shown, [field]: stored || null },
});

export type Sessions = ReturnType<typeof makeSessions>;

class SessionsOf<S extends Session<unknown>> {
  readonly #target: () => Target | null;
  readonly #open = new Map<string, S>();
  constructor(target: () => Target | null) {
    this.#target = target;
  }
  get(annotationKey: string): S | undefined {
    return this.#open.get(sessionID(this.#target(), annotationKey));
  }
  set(annotationKey: string, session: S): void {
    this.#open.set(sessionID(session.target, annotationKey), session);
  }
  values(): S[] {
    return [...this.#open.values()];
  }
  alsoUnder(newKey: string, { target, key }: UnsentAnnotation): void {
    const session = this.#open.get(sessionID(target, key));
    if (!session) return;
    session.annotationKey = newKey;
    this.set(newKey, session);
  }
  close(annotationKey: string): S | undefined {
    const session = this.get(annotationKey);
    for (const [id, open] of this.#open)
      if (open === session) this.#open.delete(id);
    return session;
  }
}

const sessionID = (target: Target | null, annotationKey: string) =>
  `${target}/${annotationKey}`;

export function makeSessions(target: () => Target | null) {
  const texts = {
    comment: new SessionsOf<TextSession>(target),
    text: new SessionsOf<TextSession>(target),
  };
  const tags = new SessionsOf<TagSession>(target);
  const all = () => [texts.comment, texts.text, tags];
  return {
    texts,
    tags,
    isOpen: (annotationKey: string) =>
      all().some((sessions) => sessions.get(annotationKey)),
    isOpenAsCurrentKey: (annotationKey: string) =>
      all().some(
        (sessions) =>
          sessions.get(annotationKey)?.annotationKey === annotationKey,
      ),
    isOnlyOnOtherTarget: (annotationKey: string) =>
      all().some(
        (sessions) =>
          !sessions.get(annotationKey) &&
          sessions
            .values()
            .some((session) => session.annotationKey === annotationKey),
      ),
    alsoUnder: (newKey: string, before: UnsentAnnotation) => {
      for (const sessions of all()) sessions.alsoUnder(newKey, before);
    },
    keys: () =>
      new Set(
        all().flatMap((sessions) =>
          sessions.values().map(({ annotationKey }) => annotationKey),
        ),
      ),
    isOpenOn: (attachmentKey: string) =>
      all().some((sessions) =>
        sessions
          .values()
          .some((session) => session.attachmentKey === attachmentKey),
      ),
  };
}

export const makeEditors = Effect.fnUntraced(function* (
  { texts, tags }: Sessions,
  host: EditorHost,
) {
  const fibers = yield* FiberSet.make();

  const enterText = Effect.fnUntraced(function* (
    field: TextField,
    session: TextSession,
  ) {
    const text = storedForm(session.target, "text", session.value) ?? "";
    session.failure = null;
    if (text === session.stored) return;
    const outcome = yield* host.edit(
      session.annotationKey,
      textEdits(field, session.stored, text),
    );
    session.failure = outcome.kind === "failed" ? outcome.failure : null;
    if (outcome.kind === "failed") return;
    session.stored = text;
  });

  const enterTags = Effect.fnUntraced(function* (session: TagSession) {
    const wanted = [
      ...new Set(
        session.value.flatMap(
          (name) => storedForm(session.target, "tag", name) ?? [],
        ),
      ),
    ];
    const change = typedTagChange(session, session.stored, wanted);
    session.failure = null;
    if (noTagChange(change)) return;
    const outcome = yield* host.edit(session.annotationKey, tagEdits(change));
    session.failure = outcome.kind === "failed" ? outcome.failure : null;
    if (outcome.kind === "failed") return;
    session.stored = wanted;
  });

  const endTagTyping = Effect.fnUntraced(function* (session: TagSession) {
    const { annotationKey } = session;
    const name = yield* host.tagTyping(annotationKey);
    if (name === undefined) return;
    session.value = [...new Set([...session.value, name])];
    yield* enterTags(session);
    if (!session.failure) yield* host.typeTag(annotationKey, "");
  });

  const inBackground = (key: string, work: Effect.Effect<void>) =>
    FiberSet.run(
      fibers,
      Effect.andThen(
        work,
        Effect.sync(() => host.changed(key)),
      ),
    );

  const failureOf = ({ annotationKey, failure }: Session<unknown>) =>
    failure ? Effect.succeed(failure) : host.notStored(annotationKey);

  const save = Effect.fnUntraced(function* (
    session: Session<unknown>,
    enter: Effect.Effect<void>,
  ) {
    const { annotationKey } = session;
    yield* enter;
    yield* host.store;
    const failure = yield* failureOf(session);
    if (failure) host.changed(annotationKey);
    return failure;
  });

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
    const failure = session ? yield* failureOf(session) : null;
    return {
      annotationKey,
      attachmentKey,
      baseline: session?.baseline ?? fresh,
      text: session?.value ?? conflict?.attempted ?? "",
      state: conflict ? { kind: "conflict", fresh } : draftState(failure),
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
        target: held.target,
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
      yield* enterText(field, session);
    }
    host.changed(annotationKey);
    return yield* textDraft(field, annotationKey);
  });

  const recordText = Effect.fnUntraced(function* (
    field: TextField,
    session: TextSession,
    shown: AnnotationRecord,
  ) {
    if (session.stored === session.baseline) return;
    const { before, after } = textSessionEdit(field, session, shown);
    yield* host.recordEdit(before, after, field);
  });

  const followZotero = Effect.gen(function* () {
    for (const field of TEXT_FIELDS)
      for (const { annotationKey } of texts[field].values()) {
        const shown = yield* host.shown(annotationKey);
        const session = texts[field].get(annotationKey);
        if (!shown || !session) continue;
        const text = shown[field] ?? "";
        const isChangeOfZotero = text !== session.stored;
        if (!isChangeOfZotero) continue;
        yield* recordText(field, session, shown);
        session.baseline = session.value = session.stored = text;
        host.changed(annotationKey);
      }
  });

  const closeText = (field: TextField, annotationKey: string) => {
    const session = texts[field].close(annotationKey);
    if (session) host.closed(session, annotationKey);
  };

  const submitText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ): Effect.fn.Return<MutationState> {
    const session = texts[field].get(annotationKey);
    if (!session) return IDLE;
    const failure = yield* save(session, enterText(field, session));
    if (failure) return { kind: "failed", failure };
    const isClosed = texts[field].get(session.annotationKey) !== session;
    if (isClosed) return IDLE;
    const question = yield* host.question(session.annotationKey);
    if (question && textOf(question, field)) {
      closeText(field, annotationKey);
      return { kind: "conflict", conflict: question.conflict };
    }
    const shown = yield* host.shown(session.annotationKey);
    if (shown) yield* recordText(field, session, shown);
    closeText(field, annotationKey);
    return IDLE;
  });

  const closeEditor = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ): Effect.fn.Return<ClosedEdit> {
    const session = texts[field].get(annotationKey);
    const outcome = yield* submitText(field, annotationKey);
    const key = session?.annotationKey ?? annotationKey;
    const text = session?.value ?? (yield* host.shown(key))?.[field] ?? "";
    const reason =
      outcome.kind === "failed" ? outcome.failure : yield* host.notStored(key);
    if (reason) return { kind: "not-kept", text, reason };
    const status = yield* host.unsent(key);
    return status ? { kind: "waiting", text, status } : { kind: "saved" };
  });

  const answerText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
    choice: "mine" | "both",
  ): Effect.fn.Return<MutationState> {
    const session = texts[field].get(annotationKey);
    const failure =
      session && (yield* save(session, enterText(field, session)));
    if (failure) return { kind: "failed", failure };
    const question = yield* host.question(annotationKey);
    if (!question || !textOf(question, field))
      return yield* submitText(field, annotationKey);
    const outcome = yield* host.answer(annotationKey, choice);
    if (session && outcome.kind !== "failed") closeText(field, annotationKey);
    return outcome;
  });

  const takeBack = Effect.fnUntraced(function* (
    annotationKey: string,
    edits: EditsOf,
  ) {
    yield* host.edit(annotationKey, edits);
    yield* inBackground(
      annotationKey,
      Effect.gen(function* () {
        yield* host.store;
        const failure = yield* host.notStored(annotationKey);
        if (failure) yield* host.tellFailure({ kind: "failed", failure });
      }),
    );
  });

  const discardText = Effect.fnUntraced(function* (
    field: TextField,
    annotationKey: string,
  ) {
    const session = texts[field].get(annotationKey);
    if (session) closeText(field, annotationKey);
    const question = yield* host.question(annotationKey);
    if (question && textOf(question, field))
      return yield* inBackground(
        annotationKey,
        Effect.flatMap(host.answer(annotationKey, "zotero"), (outcome) =>
          host.tellFailure(outcome),
        ),
      );
    if (session && session.stored !== session.baseline)
      yield* takeBack(
        annotationKey,
        textEdits(field, session.stored, session.baseline),
      );
  });

  const tagDraft = Effect.fnUntraced(function* (
    annotationKey: string,
  ): Effect.fn.Return<TagDraft | null> {
    const session = tags.get(annotationKey);
    if (!session) return null;
    const failure = yield* failureOf(session);
    return {
      annotationKey,
      attachmentKey: session.attachmentKey,
      baseline: session.baseline,
      names: session.value,
      state: draftState(failure),
    };
  });

  const editTags = Effect.fnUntraced(function* (
    annotationKey: string,
    names?: readonly string[],
  ): Effect.fn.Return<TagDraft | null> {
    let session = tags.get(annotationKey);
    if (!session) {
      const held = yield* host.editable(annotationKey, "tags");
      if (!held) return null;
      const { target, attachmentKey, record } = held;
      session = {
        target,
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
      yield* enterTags(session);
      yield* inBackground(annotationKey, host.store);
    }
    host.changed(annotationKey);
    return yield* tagDraft(annotationKey);
  });

  const typeTag = Effect.fnUntraced(function* (
    annotationKey: string,
    text: string,
  ) {
    if (tags.get(annotationKey)) yield* host.typeTag(annotationKey, text);
  });

  const closeTags = (annotationKey: string) => {
    const session = tags.close(annotationKey);
    if (session) host.closed(session, annotationKey);
  };

  const submitTags = Effect.fnUntraced(function* (
    annotationKey: string,
  ): Effect.fn.Return<MutationState> {
    const session = tags.get(annotationKey);
    if (!session) return IDLE;
    yield* endTagTyping(session);
    const failure = yield* save(session, enterTags(session));
    if (failure) return { kind: "failed", failure };
    const after = yield* host.shown(session.annotationKey);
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
    yield* typeTag(annotationKey, "");
    closeTags(annotationKey);
    const change = typedTagChange(session, session.stored, session.baseline);
    if (!noTagChange(change)) yield* takeBack(annotationKey, tagEdits(change));
  });

  const closeTagEditor = Effect.fnUntraced(function* (annotationKey: string) {
    const session = tags.get(annotationKey);
    if (!session) return;
    yield* endTagTyping(session);
    if (session.stored === session.baseline) closeTags(annotationKey);
  });

  return {
    followZotero,
    closeEditor,
    closeTagEditor,
    typeTag,
    textDraft,
    editText,
    submitText,
    answerText,
    discardText,
    tagDraft,
    editTags,
    submitTags,
    discardTags,
    storeAndClose: Effect.fnUntraced(function* (annotationKey: string) {
      const typed = tags.get(annotationKey);
      if (typed) yield* endTagTyping(typed);
      yield* host.store;
      if (yield* host.notStored(annotationKey)) return;
      for (const field of ["comment", "text"] as const)
        if (texts[field].get(annotationKey)?.failure === null)
          closeText(field, annotationKey);
      if (!typed?.failure) closeTags(annotationKey);
    }),
  };
});
