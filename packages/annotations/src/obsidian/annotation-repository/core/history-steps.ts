import type { LockReason } from "#core/annotation-repository/lock.ts";
import type {
  HistoryChange,
  HistoryContent,
  HistoryDirection,
  HistoryFields,
  HistoryOutcome,
  HistoryStep,
  PendingExistenceStep,
  PendingStep,
  TagHistoryStep,
} from "#obsidian/annotation-repository/history.ts";
import type {
  AnnotationTag,
  GeometryEdit,
  MutationState,
  TagChange,
  TextField,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import { Effect } from "effect";

import type { HistoryHost } from "./history-record.ts";
import type { AnnotationRecord } from "./model.ts";
import type {
  CreateOutcome,
  WriteReadError,
  WriteRunFailed,
} from "./writes.ts";

import {
  AnnotationHistory,
  contentOf,
  historyFieldsOf,
  isRestore,
  opposite,
  sameContent,
  stillHeldAfterConflict,
  stillHolds,
} from "#obsidian/annotation-repository/history.ts";
import {
  annotationTags,
  IDLE,
  mergeTags,
  noTagChange,
  tagChange,
  TEXT_FIELDS,
} from "#obsidian/annotation-repository/write.ts";

type StepError = WriteRunFailed | WriteReadError;

type StepWrite = Effect.Effect<MutationState, WriteRunFailed>;

export interface StepHost extends HistoryHost {
  savePending(attachmentKey: string): boolean;
  beingEdited(annotationKey: string): Effect.Effect<boolean>;
  blocked(attachmentKey: string): Effect.Effect<WriteFailure | null>;
  locked(
    annotationKeys: readonly string[],
    kind: HistoryStep["kind"],
  ): Effect.Effect<LockReason | null>;
  /** The record that a write starts from. */
  held(
    annotationKey: string,
  ): Effect.Effect<AnnotationRecord | undefined, WriteReadError>;
  /** The record after a write. */
  settled(annotationKey: string): Effect.Effect<AnnotationRecord | undefined>;
  recolor(annotationKey: string, color: string): StepWrite;
  writeText(annotationKey: string, field: TextField, value: string): StepWrite;
  moveTo(annotationKey: string, edit: GeometryEdit): StepWrite;
  /** `sent`: the record that the tags were merged into. */
  changeTags(
    annotationKey: string,
    change: TagChange<AnnotationTag>,
  ): Effect.Effect<
    { outcome: MutationState; sent: AnnotationRecord | undefined },
    WriteRunFailed
  >;
  erase(annotationKey: string): StepWrite;
  restore(
    attachmentKey: string,
    annotationKey: string,
    content: HistoryContent,
  ): Effect.Effect<CreateOutcome, WriteReadError>;
  discard(annotationKey: string): Effect.Effect<void>;
}

const openHistory = Effect.fnUntraced(function* (
  host: HistoryHost,
  attachmentKey: string,
) {
  const standing = host.histories.get(attachmentKey);
  if (standing) {
    standing.hold();
    return;
  }
  host.histories.set(attachmentKey, new AnnotationHistory());
  yield* Effect.logDebug("An annotation history opened").pipe(
    Effect.annotateLogs({ attachmentKey }),
  );
  host.publish({ _tag: "history-changed", attachmentKey });
});

const closeHistory = Effect.fnUntraced(function* (
  host: HistoryHost,
  attachmentKey: string,
) {
  const standing = host.histories.get(attachmentKey);
  if (!standing || standing.release() > 0) return;
  host.histories.delete(attachmentKey);
  yield* Effect.logDebug("An annotation history closed").pipe(
    Effect.annotateLogs({ attachmentKey }),
  );
  host.publish({ _tag: "history-changed", attachmentKey });
});

function canUndo(
  host: StepHost,
  attachmentKey: string,
): Effect.Effect<boolean> {
  return stepStands(host, attachmentKey, "undo");
}

function canRedo(
  host: StepHost,
  attachmentKey: string,
): Effect.Effect<boolean> {
  return stepStands(host, attachmentKey, "redo");
}

function undo(
  host: StepHost,
  attachmentKey: string,
): Effect.Effect<HistoryOutcome, StepError> {
  return stepHistory(host, attachmentKey, "undo");
}

function redo(
  host: StepHost,
  attachmentKey: string,
): Effect.Effect<HistoryOutcome, StepError> {
  return stepHistory(host, attachmentKey, "redo");
}

const stepHistory = Effect.fnUntraced(function* (
  host: StepHost,
  attachmentKey: string,
  direction: HistoryDirection,
): Effect.fn.Return<HistoryOutcome, StepError> {
  const history = host.histories.get(attachmentKey);
  if (!history || host.steppingAttachments.has(attachmentKey))
    return { kind: "idle" };
  if (host.savePending(attachmentKey)) return { kind: "idle" };
  const step = history.peek(direction);
  if (!step || (yield* beingEdited(host, step))) return { kind: "idle" };
  if (yield* host.blocked(attachmentKey)) return { kind: "blocked" };
  const locked = yield* host.locked(
    step.changes.map(({ annotationKey }) => annotationKey),
    step.kind,
  );
  if (locked) return { kind: "locked", reason: locked };

  return yield* Effect.acquireUseRelease(
    Effect.sync(() => host.steppingAttachments.add(attachmentKey)),
    () => takeStep(host, step, { attachmentKey, direction, history }),
    () =>
      Effect.sync(() => {
        host.steppingAttachments.delete(attachmentKey);
        host.publish({ _tag: "history-changed", attachmentKey });
      }),
  );
});

const stepStands = Effect.fnUntraced(function* (
  host: StepHost,
  attachmentKey: string,
  direction: HistoryDirection,
) {
  const step = host.histories.get(attachmentKey)?.peek(direction);
  return !!step && !(yield* beingEdited(host, step));
});

const beingEdited = Effect.fnUntraced(function* (
  host: StepHost,
  step: PendingStep,
) {
  for (const { annotationKey } of step.changes)
    if (yield* host.beingEdited(annotationKey)) return true;
  return false;
});

const takeStep = Effect.fnUntraced(function* (
  host: StepHost,
  step: PendingStep,
  {
    attachmentKey,
    direction,
    history,
  }: {
    attachmentKey: string;
    direction: HistoryDirection;
    history: AnnotationHistory;
  },
): Effect.fn.Return<HistoryOutcome, StepError> {
  if (step.kind === "existence") {
    return yield* takeExistenceStep(host, step, {
      attachmentKey,
      direction,
      history,
    });
  }
  if (step.kind === "tags") {
    return yield* takeTagStep(host, step, {
      attachmentKey,
      direction,
      history,
    });
  }
  const checked: { change: HistoryChange; record: AnnotationRecord }[] = [];
  for (const change of step.changes) {
    const record = yield* host.held(change.annotationKey);
    if (record && stillHolds(change.after, record)) {
      checked.push({ change, record });
      continue;
    }
    yield* Effect.logDebug(
      "A history step was dropped: Zotero holds another value",
    ).pipe(
      Effect.annotateLogs({
        attachmentKey,
        annotationKey: change.annotationKey,
        kind: step.kind,
        missing: !record,
      }),
    );
    history.drop(direction, step);
    return { kind: "changed", annotationKey: change.annotationKey };
  }

  const left: HistoryChange[] = [];
  let stopped: HistoryOutcome | undefined;
  for (const { change, record } of checked) {
    const { annotationKey } = change;
    const before = historyFieldsOf(step.kind, record) ?? change.after;
    let outcome = yield* stepWrite(host, annotationKey, change.before);
    if (
      outcome.kind === "conflict" &&
      stillHeldAfterConflict(change.after, outcome.conflict)
    ) {
      outcome = yield* stepWrite(host, annotationKey, change.before);
    }
    if (outcome.kind === "failed") {
      stopped = failedStep(outcome.failure, left, {
        direction,
        total: step.changes.length,
      });
      break;
    }
    if (outcome.kind !== "idle") {
      yield* host.discard(annotationKey);
      stopped = { kind: "changed", annotationKey };
      break;
    }
    const settled = yield* host.settled(annotationKey);
    left.push({
      annotationKey,
      before,
      after:
        (settled ? historyFieldsOf(step.kind, settled) : null) ?? change.before,
    });
  }

  history.drop(direction, step);
  if (!stopped || left.length > 0) {
    history.push(opposite(direction), {
      kind: step.kind,
      changes: left,
      ...(step.standsAlone && { standsAlone: true }),
    });
  }
  if (stopped) return stopped;
  return { kind: "stepped", annotationKey: left[0]!.annotationKey };
});

function failedStep(
  failure: WriteFailure,
  confirmed: readonly HistoryChange[],
  { direction, total }: { direction: HistoryDirection; total: number },
): HistoryOutcome {
  return {
    kind: "failed",
    failure,
    ...(confirmed.length > 0 && {
      partial: {
        direction,
        annotationKeys: confirmed.map(({ annotationKey }) => annotationKey),
        total,
      },
    }),
  };
}

function stepWrite(
  host: StepHost,
  annotationKey: string,
  fields: HistoryFields,
): Effect.Effect<MutationState, WriteRunFailed> {
  return Effect.acquireUseRelease(
    Effect.sync(() => host.steppingWrites.add(annotationKey)),
    () => fieldWrite(host, annotationKey, fields),
    () => Effect.sync(() => host.steppingWrites.delete(annotationKey)),
  );
}

function fieldWrite(
  host: StepHost,
  annotationKey: string,
  fields: HistoryFields,
): Effect.Effect<MutationState, WriteRunFailed> {
  if (fields.color !== undefined) {
    return host.recolor(annotationKey, fields.color);
  }
  for (const field of TEXT_FIELDS) {
    const value = fields[field];
    if (value !== undefined) {
      return host.writeText(annotationKey, field, value);
    }
  }
  if (fields.geometry !== undefined) {
    return host.moveTo(annotationKey, fields.geometry);
  }
  return Effect.succeed(IDLE);
}

const takeTagStep = Effect.fnUntraced(function* (
  host: StepHost,
  step: TagHistoryStep,
  {
    attachmentKey,
    direction,
    history,
  }: {
    attachmentKey: string;
    direction: HistoryDirection;
    history: AnnotationHistory;
  },
): Effect.fn.Return<HistoryOutcome, StepError> {
  const [{ annotationKey, tags }] = step.changes;
  const record = yield* host.held(annotationKey);
  if (!record) {
    yield* Effect.logDebug(
      "A history step was dropped: Zotero no longer holds it",
    ).pipe(
      Effect.annotateLogs({ attachmentKey, annotationKey, kind: step.kind }),
    );
    history.drop(direction, step);
    return { kind: "changed", annotationKey };
  }
  const reverse: TagChange<AnnotationTag> = {
    added: tags.removed,
    removed: tags.added,
  };
  const current = annotationTags(record);
  if (noTagChange(tagChange(current, mergeTags(current, reverse)))) {
    yield* Effect.logDebug(
      "A tag step had nothing to write: Zotero holds its names",
    ).pipe(Effect.annotateLogs({ attachmentKey, annotationKey }));
    history.drop(direction, step);
    return { kind: "stepped", annotationKey };
  }

  const { outcome, sent } = yield* Effect.acquireUseRelease(
    Effect.sync(() => host.steppingWrites.add(annotationKey)),
    () => host.changeTags(annotationKey, reverse),
    () => Effect.sync(() => host.steppingWrites.delete(annotationKey)),
  );
  history.drop(direction, step);
  if (outcome.kind === "failed") {
    return { kind: "failed", failure: outcome.failure };
  }
  const settled = yield* host.settled(annotationKey);
  const left =
    settled &&
    tagChange(annotationTags(sent ?? record), annotationTags(settled));
  if (left && !noTagChange(left)) {
    history.push(opposite(direction), {
      kind: step.kind,
      changes: [{ annotationKey, tags: left }],
    });
  }
  return { kind: "stepped", annotationKey };
});

const takeExistenceStep = Effect.fnUntraced(function* (
  host: StepHost,
  pending: PendingExistenceStep,
  {
    attachmentKey,
    direction,
    history,
  }: {
    attachmentKey: string;
    direction: HistoryDirection;
    history: AnnotationHistory;
  },
): Effect.fn.Return<HistoryOutcome, StepError> {
  for (const change of pending.changes) {
    const record = (yield* host.held(change.annotationKey)) ?? null;
    if (sameContent(change.after.content ?? null, record)) continue;
    yield* Effect.logDebug(
      "A history step was dropped: Zotero holds another value",
    ).pipe(
      Effect.annotateLogs({
        attachmentKey,
        annotationKey: change.annotationKey,
        kind: pending.kind,
        missing: !record,
      }),
    );
    history.take(direction, pending);
    return { kind: "changed", annotationKey: change.annotationKey };
  }

  const { step, rename } = history.take(direction, pending);

  const left: HistoryChange[] = [];
  let stopped: HistoryOutcome | undefined;
  let removed: { annotationKey: string; pageIndex: number } | null = null;
  for (const change of step.changes) {
    const wanted = change.before.content ?? null;
    const standing = change.after.content;
    if (wanted === null) {
      if (!standing) continue;
      const erased = yield* host.erase(change.annotationKey);
      if (erased.kind === "failed") {
        stopped = failedStep(erased.failure, left, {
          direction,
          total: step.changes.length,
        });
        break;
      }
      if (erased.kind !== "idle") {
        yield* host.discard(change.annotationKey);
        stopped = { kind: "changed", annotationKey: change.annotationKey };
        break;
      }
      removed ??= {
        annotationKey: change.annotationKey,
        pageIndex: standing.position.pageIndex,
      };
      left.push({
        annotationKey: change.annotationKey,
        before: { content: standing },
        after: { content: null },
      });
      continue;
    }
    const made = yield* host.restore(
      attachmentKey,
      change.annotationKey,
      wanted,
    );
    if (made.kind === "failed") {
      stopped = failedStep(made.failure, left, {
        direction,
        total: step.changes.length,
      });
      break;
    }
    rename(change.annotationKey, made.annotationKey);
    const settled = (yield* host.settled(made.annotationKey)) ?? null;
    left.push({
      annotationKey: made.annotationKey,
      before: { content: standing ?? null },
      after: { content: (settled && contentOf(settled)) ?? wanted },
    });
  }

  if (!stopped || left.length > 0) {
    history.push(opposite(direction), { ...step, changes: left });
  }
  if (stopped) return stopped;
  if (removed) return { kind: "removed", ...removed };
  const count = step.changes.filter(
    (change) => isRestore(change) && change.lock === "another-user",
  ).length;
  yield* Effect.logDebug("An existence step was taken").pipe(
    Effect.annotateLogs({
      attachmentKey,
      direction,
      restored: step.changes.filter(isRestore).length,
      restoredAsCreator: count,
    }),
  );
  return {
    kind: "stepped",
    annotationKey: left[0]!.annotationKey,
    ...(count > 0 && { restoredAsCreator: { count } }),
  };
});

export { openHistory, closeHistory, canUndo, canRedo, undo, redo };
