import type { LockedVerb } from "#core/annotation-repository/lock.ts";
import type { Where } from "#core/unsent-annotation/delivery.ts";
import type { Choice, UnitEdit } from "#core/unsent-annotation/gestures.ts";
import type {
  AnnotationIdentity,
  Beside,
  Target,
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type {
  AnswerStep,
  HistoryHost,
} from "#obsidian/annotation-repository/core/history-record.ts";
import type {
  AnnotationRecord,
  CreateOutcome,
  GroupKind,
  GroupWrite,
} from "#obsidian/annotation-repository/core/model.ts";
import type { HistoryContent } from "#obsidian/annotation-repository/history.ts";
import type {
  AnnotationDraft,
  GeometryEdit,
  GeometryInput,
  MutationState,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import { DateTime, Effect, Equal, Random } from "effect";

import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { Found, makeLists } from "./lists.ts";
import { ownRecord } from "./lists.ts";
import type { Question } from "./questions.ts";
import { nextQuestionOf } from "./questions.ts";
import type { UnsentSender } from "./sender.ts";
import { annotationUnits, cutPdfText, drawnRecord } from "./units.ts";
import type { UnsentAnnotations } from "./unsent-annotations.ts";
import { givenUp } from "./unsent-annotations.ts";

import { lockRefuses } from "#core/annotation-repository/lock.ts";
import { turnedDownBeside } from "#core/unsent-annotation/delivery.ts";
import {
  answered,
  answeredForUnit,
  answeredWithBoth,
  dropped,
  edited,
  erased,
  opened,
  retried,
  undeleted,
  withTagTyping,
} from "#core/unsent-annotation/gestures.ts";
import { markOf, markUnit } from "#core/unsent-annotation/mark.ts";
import {
  created,
  hasQuestion,
  shownFields,
  unitsOf,
  valueOf,
  wantedFields,
} from "#core/unsent-annotation/model.ts";
import { newAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import { storedForm } from "#core/unsent-annotation/stored-form.ts";
import {
  recordAnswer,
  recordExistence,
  recordGroup,
  recordStep,
} from "#obsidian/annotation-repository/core/history-record.ts";
import {
  contentOf,
  historyFieldsOf,
} from "#obsidian/annotation-repository/history.ts";
import {
  IDLE,
  MAX_POSITION_LENGTH,
  wireColor,
  writePosition,
} from "#obsidian/annotation-repository/write.ts";

type Lists = Effect.Success<ReturnType<typeof makeLists>>;

const failed = (failure: WriteFailure): MutationState => ({
  kind: "failed",
  failure,
});
const UNKNOWN: MutationState = failed({ kind: "unknown-annotation" });

interface Applied {
  readonly outcome: MutationState;
  readonly unsentBefore: UnsentAnnotation | null;
  readonly fields: UnitFields | null;
  readonly before: AnnotationRecord | null;
  readonly after: AnnotationRecord | null;
  readonly asked: Question | null;
}

const NOTHING: Omit<Applied, "outcome"> = {
  unsentBefore: null,
  fields: null,
  before: null,
  after: null,
  asked: null,
};

type GestureEvent = (
  record: UnsentAnnotation | null,
  found: Found,
) => UnsentAnnotation | null;

const looksOf = (shown: AnnotationRecord) => ({
  text: shown.text,
  comment: shown.comment,
  color: shown.color,
  tags: shown.tags.toSorted(),
  pageLabel: shown.pageLabel,
  position: shown.position,
});

const rowOf = ({ row }: Found) => row?.copy ?? null;

const withUnsentChanges = (
  record: UnsentAnnotation,
  beside: Beside,
): UnitFields => ({
  ...shownFields(record, beside),
  ...("changes" in record.wish && wantedFields(record.wish.changes)),
});

const drawnAs = (
  { attachmentKey, rows, row }: Found,
  record: AnnotationIdentity,
  fields: UnitFields,
) =>
  drawnRecord(
    row?.record ?? ownRecord({ ...record, attachmentKey }),
    fields,
    rows.contentType,
  );

const recordIn = (
  { rows, attachmentKey, row }: Found,
  held: UnsentAnnotation | null,
) =>
  held ??
  (row
    ? opened(
        {
          key: row.record.key,
          target: rows.target,
          attachmentKey,
          type: row.record.type,
        },
        row.copy,
      )
    : null);

const fieldsIn = (found: Found, record: UnsentAnnotation | null) =>
  record && shownFields(record, found.beside(record));

const shownIn = (found: Found, record: UnsentAnnotation | null) => {
  const fields = fieldsIn(found, record);
  return record && fields && drawnAs(found, record, fields);
};

export type Answer = Choice | "both";

type Answers = Readonly<Record<Choice, UnsentAnnotation>> & {
  readonly both?: UnsentAnnotation;
};

const answersTo = (
  record: UnsentAnnotation,
  unit: Question["unit"],
  beside: Beside,
): Answers | null => {
  if (unit)
    return {
      mine: answeredForUnit(record, unit, "mine"),
      zotero: answeredForUnit(record, unit, "zotero"),
      ...(unit === "comment" && { both: answeredWithBoth(record, beside) }),
    };
  if (hasQuestion(record))
    return {
      mine: answered(record, "mine"),
      zotero: answered(record, "zotero"),
    };
  return beside.turnedDown
    ? { mine: retried(record), zotero: dropped(record) }
    : null;
};

const HISTORY_KIND = {
  mark: "geometry",
  color: "color",
  comment: "comment",
} as const satisfies Record<NonNullable<Question["unit"]>, AnswerStep["kind"]>;

const stepBetween = (
  found: Found,
  answers: {
    readonly unit: Question["unit"];
    readonly other: UnsentAnnotation;
    readonly given: UnsentAnnotation;
  },
): AnswerStep | null => {
  const { unit, given } = answers;
  const shownWith = (record: UnsentAnnotation) => {
    const beside = { row: rowOf(found), turnedDown: false };
    const fields = shownFields(record, beside);
    return fields && drawnAs(found, record, fields);
  };
  const other = shownWith(answers.other);
  const now = shownWith(given);
  const samePageLabel = other?.pageLabel === now?.pageLabel;
  const kind = unit && samePageLabel ? HISTORY_KIND[unit] : "existence";
  const fieldsOf = (shown: AnnotationRecord | null) =>
    kind === "existence"
      ? { content: shown && contentOf(shown) }
      : shown && historyFieldsOf(kind, shown);
  const before = fieldsOf(other);
  const after = fieldsOf(now);
  if (!before || !after || Equal.equals(before, after)) return null;
  return { kind, change: { annotationKey: given.key, before, after } };
};

export const makeGestures = (deps: {
  readonly lists: Lists;
  readonly unsent: UnsentAnnotations["Service"];
  readonly sender: UnsentSender["Service"];
  readonly history: HistoryHost;
  readonly blocked: (
    attachmentKey: string,
  ) => Effect.Effect<WriteFailure | null>;
  readonly tellShortened: Effect.Effect<void>;
}) => {
  const { lists, unsent, sender, history } = deps;

  const refusal = Effect.fnUntraced(function* (
    { attachmentKey, shown }: Found,
    verb: LockedVerb,
  ): Effect.fn.Return<WriteFailure | null> {
    const blocked = yield* deps.blocked(attachmentKey);
    if (blocked) return blocked;
    return shown?.lock && lockRefuses(shown.lock, verb)
      ? { kind: "locked", reason: shown.lock.reason }
      : null;
  });

  const store = Effect.fnUntraced(function* (
    where: Where,
    change: ReturnType<UnsentAnnotations["Service"]["change"]>,
    { endsRequest }: { readonly endsRequest: boolean },
  ) {
    if (!endsRequest) yield* sender.touched(where);
    const stored = yield* Effect.exit(change);
    const made = stored._tag === "Success" ? stored.value : null;
    // If the sender hears it sooner, the request that ends here can go again.
    if (endsRequest && made?.after !== made?.before)
      yield* sender.touched(where);
    return stored;
  });

  const apply = Effect.fnUntraced(function* (
    annotationKey: string,
    event: GestureEvent,
    {
      write = "change",
      endsRequest = false,
    }: {
      readonly write?: "change" | "changeTyped";
      readonly endsRequest?: boolean;
    } = {},
  ): Effect.fn.Return<Applied> {
    const found = yield* lists.find(annotationKey);
    if (!found) return { ...NOTHING, outcome: UNKNOWN };
    const { rows, attachmentKey } = found;
    const stored = yield* store(
      { key: annotationKey, attachmentKey },
      unsent[write](
        {
          target: rows.target,
          key: annotationKey,
          replicaVersion: rows.libraryVersion,
        },
        (held) => event(recordIn(found, held), found),
      ),
      { endsRequest },
    );
    if (stored._tag === "Failure") {
      yield* Effect.logError(
        "An annotation change was not stored",
        stored.cause,
      ).pipe(Effect.annotateLogs({ annotationKey }));
      return { ...NOTHING, outcome: failed({ kind: "not-stored" }) };
    }
    const made = stored.value;
    if (!made) return { ...NOTHING, outcome: UNKNOWN };
    const unsentBefore = recordIn(found, made.before);
    const next = recordIn(found, made.after);
    const asked = next && nextQuestionOf(next, rows.contentType);
    return {
      outcome: asked ? { kind: "conflict", conflict: asked.conflict } : IDLE,
      asked,
      unsentBefore,
      fields: fieldsIn(found, unsentBefore),
      before: shownIn(found, unsentBefore),
      after: shownIn(found, next),
    };
  });

  const edit = Effect.fnUntraced(function* (
    annotationKey: string,
    editsOf: (shown: UnitFields) => readonly UnitEdit[],
    options?: { readonly write: "changeTyped" },
  ) {
    const applied = yield* apply(
      annotationKey,
      (record, found) => {
        const shown = fieldsIn(found, record);
        if (!shown) return null;
        return editsOf(shown).reduce<UnsentAnnotation | null>(
          (held, change) => held && edited(held, change, found.beside(held)),
          record,
        );
      },
      options,
    );
    const { asked, fields } = applied;
    const askedAboutThisEdit =
      !asked || editsOf(fields ?? {}).some(({ unit }) => unit === asked.unit);
    return askedAboutThisEdit ? applied : { ...applied, outcome: IDLE };
  });

  const oneEdit = Effect.fnUntraced(function* (
    annotationKey: string,
    change: {
      readonly verb: "color" | "comment" | "geometry";
      readonly edits: (shown: UnitFields) => readonly UnitEdit[];
      readonly input?: GeometryInput;
      readonly gather?: GroupWrite[];
    },
  ): Effect.fn.Return<MutationState> {
    const found = yield* lists.find(annotationKey);
    if (!found?.shown) return UNKNOWN;
    const { attachmentKey } = found;
    const refused = yield* refusal(found, change.verb);
    if (refused) return failed(refused);
    const { outcome, before, after } = yield* edit(annotationKey, change.edits);
    if (outcome.kind === "failed" || !before || !after) return outcome;
    const applied = {
      kind: "record",
      record: after,
      write: change.verb,
    } as const;
    if (change.gather) change.gather.push({ attachmentKey, before, applied });
    else
      yield* recordStep(history, before, {
        attachmentKey,
        applied,
        ...(change.input === "keyboard" && {
          join: { input: change.input, at: yield* DateTime.now },
        }),
      });
    return outcome;
  });

  const recolor = (
    annotationKey: string,
    color: string,
    gather?: GroupWrite[],
  ) =>
    oneEdit(annotationKey, {
      verb: "color",
      edits: (shown) => [
        { unit: "color", from: shown.color ?? null, to: wireColor(color) },
      ],
      ...(gather && { gather }),
    });

  const patchComment = Effect.fnUntraced(function* (
    annotationKey: string,
    comment: string,
  ) {
    const found = yield* lists.find(annotationKey);
    if (!found) return UNKNOWN;
    const to = storedForm(found.rows.target, "text", comment);
    return yield* oneEdit(annotationKey, {
      verb: "comment",
      edits: (shown) => [{ unit: "comment", from: shown.comment ?? null, to }],
    });
  });

  const typeTag = (annotationKey: string, text: string) =>
    apply(annotationKey, (held) => held && withTagTyping(held, text), {
      write: "changeTyped",
    });

  const patchGeometry = Effect.fnUntraced(function* (
    annotationKey: string,
    { position, sortIndex, text }: GeometryEdit,
    input: GeometryInput,
  ) {
    const moved = writePosition(position);
    if (moved.length > MAX_POSITION_LENGTH)
      return failed({ kind: "position-too-large" });
    const found = yield* lists.find(annotationKey);
    if (!found) return UNKNOWN;
    const type = found.shown?.type;
    const quotes = type === "highlight" || type === "underline";
    const quote =
      quotes && text !== undefined
        ? cutPdfText(found.rows.target, "quote", text)
        : null;
    const outcome = yield* oneEdit(annotationKey, {
      verb: "geometry",
      input,
      edits: (shown) => {
        const mark = markOf(shown);
        const to = {
          ...mark,
          position: moved,
          sortIndex,
          text: quote?.text ?? mark.text,
        };
        return [{ unit: "mark", from: shown.mark!, to: markUnit(to) }];
      },
    });
    if (quote?.cut && outcome.kind === "idle") yield* deps.tellShortened;
    return outcome;
  });

  const erase = Effect.fnUntraced(function* (
    annotationKey: string,
    gather?: GroupWrite[],
  ): Effect.fn.Return<MutationState> {
    const found = yield* lists.find(annotationKey);
    if (!found?.shown) return UNKNOWN;
    const refused = yield* refusal(found, "delete");
    if (refused) return failed(refused);
    const { outcome, unsentBefore } = yield* apply(
      annotationKey,
      (held) => held && erased(held, rowOf(found)),
    );
    if (outcome.kind !== "idle" || !unsentBefore) return outcome;
    const whole = drawnAs(
      found,
      unsentBefore,
      withUnsentChanges(unsentBefore, found.beside(unsentBefore)),
    );
    const { attachmentKey } = found;
    const applied = { kind: "deleted", annotationKey } as const;
    if (gather) gather.push({ attachmentKey, before: whole, applied });
    else yield* recordStep(history, whole, { attachmentKey, applied });
    return outcome;
  });

  const groupWrite = Effect.fnUntraced(function* (
    kind: GroupKind,
    annotationKeys: readonly string[],
    write: (
      annotationKey: string,
      gather: GroupWrite[],
    ) => Effect.Effect<MutationState>,
  ) {
    const verb = kind === "existence" ? "delete" : kind;
    for (const locked of annotationKeys) {
      const found = yield* lists.find(locked);
      const refused = found && (yield* refusal(found, verb));
      if (refused?.kind === "locked")
        return annotationKeys.map((key) =>
          key === locked ? failed(refused) : IDLE,
        );
    }
    const writes: GroupWrite[] = [];
    const outcomes = yield* Effect.forEach(
      annotationKeys,
      (key) => write(key, writes),
      { concurrency: 1 },
    );
    const byAttachment = Map.groupBy(writes, (entry) => entry.attachmentKey);
    for (const [attachmentKey, made] of byAttachment)
      yield* recordGroup(history, annotationKeys, {
        attachmentKey,
        kind,
        writes: made,
      });
    return outcomes;
  });

  const place = Effect.fnUntraced(function* (
    attachmentKey: string,
    draft: Omit<AnnotationDraft, "parentKey">,
    { restored, typed }: { restored?: string; typed?: NewAnnotationKey } = {},
  ): Effect.fn.Return<
    CreateOutcome,
    Effect.Error<ReturnType<Lists["rowsOf"]>>
  > {
    const parsed = parseIndexedKey(attachmentKey);
    const rows = yield* lists.rowsOf(attachmentKey);
    const { target } = rows;
    if (!parsed || target === null)
      return { kind: "failed", failure: { kind: "unknown-annotation" } };
    if (!typed) {
      if (writePosition(draft.position).length > MAX_POSITION_LENGTH)
        return { kind: "failed", failure: { kind: "position-too-large" } };
      const blocked = yield* deps.blocked(attachmentKey);
      if (blocked) return { kind: "failed", failure: blocked };
    }
    const isNew = restored === undefined;
    const { fields, shortened } = newFields(target, draft);
    const identity = { target, attachmentKey, type: draft.type };
    const draws = yield* Effect.replicateEffect(Random.next, 8);
    const key =
      typed ??
      restored ??
      newAnnotationKey(
        (count) => Math.floor(draws.pop()! * count),
        parsed.groupID,
      );
    const at = { target, key, replicaVersion: rows.libraryVersion };
    const event = (record: UnsentAnnotation | null) =>
      isNew
        ? created({ ...identity, key: key as NewAnnotationKey }, fields)
        : undeleted({ ...identity, key }, record, unitsOfDraft(target, draft));
    const stored = yield* store(
      { key, attachmentKey },
      typed
        ? Effect.tap(unsent.changeTyped(at, event), () => unsent.storeTyped)
        : unsent.change(at, event),
      { endsRequest: !isNew },
    );
    if (stored._tag === "Failure") {
      yield* Effect.logError("A new annotation was not stored", stored.cause);
      return { kind: "failed", failure: { kind: "not-stored" } };
    }
    if (isNew && shortened) yield* deps.tellShortened;
    return { kind: "created", annotationKey: key };
  });

  const typeNewAnnotation = Effect.fnUntraced(function* (
    attachmentKey: string,
    key: NewAnnotationKey,
    draft: Omit<AnnotationDraft, "parentKey"> | null,
  ) {
    const { target, libraryVersion } = yield* lists.rowsOf(attachmentKey);
    if (target === null) return;
    yield* unsent.changeTyped(
      { target, key, replicaVersion: libraryVersion },
      (held) =>
        draft
          ? created(
              { target, attachmentKey, key, type: draft.type },
              newFields(target, draft).fields,
            )
          : held && givenUp(held),
      { unfinished: true },
    );
  });

  const createAnnotation = Effect.fnUntraced(function* (
    attachmentKey: string,
    draft: Omit<AnnotationDraft, "parentKey">,
    { key, group }: { key?: NewAnnotationKey; group?: string } = {},
  ) {
    const outcome = yield* place(attachmentKey, draft, { typed: key });
    if (outcome.kind !== "created") return outcome;
    const { annotationKey } = outcome;
    const shown = (yield* lists.find(annotationKey))?.shown;
    const content = shown && contentOf(shown);
    if (content)
      yield* recordExistence(
        history,
        { annotationKey, before: { content: null }, after: { content } },
        { attachmentKey, group },
      );
    return outcome;
  });

  const restore = Effect.fnUntraced(function* (
    attachmentKey: string,
    annotationKey: string,
    content: HistoryContent,
  ) {
    const at = yield* recordAt(annotationKey);
    if (!at?.found.shown || at.record?.wish.kind === "delete")
      return yield* place(attachmentKey, content, { restored: annotationKey });
    const fields = unitsOfDraft(at.found.rows.target, content);
    const { outcome } = yield* edit(annotationKey, (shown) =>
      unitsOf({ ...shown, ...fields }).map((unit) => ({
        unit,
        from: valueOf(shown, unit),
        to: valueOf(fields, unit),
      })),
    );
    return outcome.kind === "failed"
      ? outcome
      : ({ kind: "created", annotationKey } as const);
  });

  const question = (annotationKey: string) =>
    Effect.map(recordAt(annotationKey), (at) =>
      at?.record ? nextQuestionOf(at.record, at.found.rows.contentType) : null,
    );

  const recordAt = Effect.fnUntraced(function* (annotationKey: string) {
    const found = yield* lists.find(annotationKey);
    if (!found) return null;
    const record = yield* unsent.find(found.rows.target, annotationKey);
    return { found, record };
  });

  const tryLibraryAgain = Effect.fnUntraced(function* (
    found: Found,
  ): Effect.fn.Return<MutationState> {
    const { target, libraryVersion } = found.rows;
    const records = yield* unsent.records;
    const own = records.filter((record) => record.target === target);
    const state = yield* sender.state;
    const refused = turnedDownBeside(found, own, state);
    yield* sender.touched(...refused);
    return yield* Effect.forEach(
      refused,
      ({ key }) =>
        unsent.change(
          { target, key, replicaVersion: libraryVersion },
          (held) => held && retried(held),
        ),
      { concurrency: 1, discard: true },
    ).pipe(
      Effect.as(IDLE),
      Effect.catch((error) =>
        Effect.as(
          Effect.logError("A refused change was not stored", error),
          failed({ kind: "not-stored" }),
        ),
      ),
    );
  });

  const answer = Effect.fnUntraced(function* (
    annotationKey: string,
    choice: Answer,
    asShown?: AnnotationRecord,
  ): Effect.fn.Return<MutationState> {
    const at = yield* recordAt(annotationKey);
    if (!at?.record) return IDLE;
    const asked = nextQuestionOf(at.record, at.found.rows.contentType);
    if (choice === "mine" && asked?.conflict.write === "delete")
      return yield* erase(annotationKey);
    if (choice === "mine" && at.found.beside(at.record).turnedDown)
      return yield* tryLibraryAgain(at.found);
    const unit = asked?.unit ?? null;
    let step = null as AnswerStep | null;
    const { outcome } = yield* apply(
      annotationKey,
      (record, found) => {
        step = null;
        if (!record) return null;
        if (choice === "mine" && !hasQuestion(record)) return record;
        const shown = shownIn(found, record);
        if (asShown && shown && !Equal.equals(looksOf(shown), looksOf(asShown)))
          return record;
        const answers = answersTo(record, unit, found.beside(record));
        const given = answers?.[choice];
        if (!given) return record;
        step = stepBetween(found, {
          unit,
          other: Equal.equals(given, answers.mine)
            ? answers.zotero
            : answers.mine,
          given,
        });
        return given;
      },
      { endsRequest: choice === "zotero" },
    );
    if (outcome.kind !== "failed" && step)
      yield* recordAnswer(history, step, {
        attachmentKey: at.found.attachmentKey,
      });
    return outcome;
  });

  return {
    edit,
    refusal,
    recordAt,
    question,
    answer,
    recolor: (annotationKey: string, color: string) =>
      recolor(annotationKey, color),
    recolorGroup: (annotationKeys: readonly string[], color: string) =>
      groupWrite("color", annotationKeys, (key, gather) =>
        recolor(key, color, gather),
      ),
    patchComment,
    typeTag,
    patchGeometry,
    erase: (annotationKey: string) => erase(annotationKey),
    eraseGroup: (annotationKeys: readonly string[]) =>
      groupWrite("existence", annotationKeys, erase),
    typeNewAnnotation,
    createAnnotation,
    restore,
  };
};

function newFields(
  target: Target,
  draft: Omit<AnnotationDraft, "parentKey">,
): { fields: UnitFields; shortened: boolean } {
  const quote = cutPdfText(target, "quote", draft.text);
  const label = cutPdfText(target, "pageLabel", draft.pageLabel);
  const fitted = { ...draft, text: quote.text, pageLabel: label.text };
  return {
    fields: unitsOfDraft(target, fitted),
    shortened: quote.cut || label.cut,
  };
}

const unitsOfDraft = (
  target: Target,
  draft: Omit<AnnotationDraft, "parentKey">,
): UnitFields =>
  annotationUnits({
    mark: {
      position: writePosition(draft.position),
      sortIndex: draft.sortIndex,
      pageLabel: draft.pageLabel,
      text: storedForm(target, "text", draft.text) ?? "",
    },
    color: draft.color,
    comment: storedForm(target, "text", draft.comment),
    tags: (draft.tags ?? []).flatMap(({ name: typed, type }) => {
      const name = storedForm(target, "tag", typed);
      return name ? [{ name, type }] : [];
    }),
  });
