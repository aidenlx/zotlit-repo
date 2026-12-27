import type {
  AnnotationLock,
  LockedVerb,
} from "#core/annotation-repository/lock.ts";
import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  HistoryJoin,
  HistoryStep,
} from "#obsidian/annotation-repository/history.ts";
import type {
  AnnotationDraft,
  ConflictedWrite,
  GeometryEdit,
  GeometryInput,
  MutationState,
  TextField,
  WriteConflict,
  WriteFailure,
  WriteTarget,
} from "#obsidian/annotation-repository/write.ts";
import {
  Cause,
  DateTime,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Result,
  Schema,
} from "effect";

import { parseAnnotationPosition } from "@zotlit/db/domain";
import { valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import {
  libraryParams,
  readCreateResult,
} from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";
import type {
  LocalApiAnnotation,
  LocalApiFailure,
  LocalApiSource,
  LocalWrite,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { DatabaseRowsError } from "./bridge.ts";
import {
  cancelTextSave,
  deletedAnnotation,
  isDeleted,
  draftFor,
  dropDrafts,
  reconcileDrafts,
  withUnsavedWords,
} from "./draft-store.ts";
import { recordExistence, recordGroup, recordStep } from "./history-record.ts";
import type { AnnotationLibraryUnresolved } from "./lists.ts";
import {
  announceReadPixels,
  attachmentHolding,
  compatibleApiSource,
  dropAttachment,
  editingCapability,
  handOff,
  letGo,
  read,
  refresh,
  rememberAcknowledgedRevision,
  sessionHolding,
  sourceStillBound,
  writeHolding,
} from "./lists.ts";
import type {
  AnnotationConfirmation,
  AnnotationMutation,
  AnnotationRecord,
  ConfirmedWrite,
  DraftedAnnotation,
  GroupKind,
  GroupWrites,
  HeldAnnotation,
  PendingProposal,
  ProposedFields,
  WriteAttempt,
} from "./model.ts";
import {
  ANNOTATIONS,
  TEXT_FIELD_SPECS,
  freshValueOf,
  fromLocalApi,
  indexedID,
} from "./model.ts";
import { leave, settle, standingOutcome, takeOver } from "./outcomes.ts";
import type { CoreState } from "./state.ts";

import { lockRefuses } from "#core/annotation-repository/lock.ts";
import { contentOf } from "#obsidian/annotation-repository/history.ts";
import {
  resolvesSilently,
  sameStoredGeometry,
} from "#obsidian/annotation-repository/reconcile.ts";
import {
  colorPatch,
  createRequest,
  eraseRequest,
  geometryPatch,
  IDLE,
  MAX_POSITION_LENGTH,
  TEXT_FIELDS,
  wireColor,
  writePosition,
} from "#obsidian/annotation-repository/write.ts";

type LockedFailure = Extract<WriteFailure, { kind: "locked" }>;

export class WriteRunFailed extends Schema.TaggedError<
  WriteRunFailed,
  { readonly brand: unique symbol }
>()("WriteRunFailed", { cause: Schema.Defect() }) {}

const UNKNOWN_OUTCOME: MutationState = {
  kind: "failed",
  failure: { kind: "unknown-outcome" },
};

type WriteTurn = (
  send: Effect.Effect<MutationState, WriteReadError>,
  own: AnnotationMutation,
) => Effect.Effect<MutationState, WriteReadError>;

type UndoTo = Partial<Pick<AnnotationRecord, TextField>>;

type Command = WriteAttempt & {
  request: (target: WriteTarget, record: AnnotationRecord) => LocalWrite;
  settle?: "re-read" | "drop";
  join?: HistoryJoin;
  propose?: (record: AnnotationRecord) => ProposedFields;
  run?: WriteTurn;
  gather?: GroupWrites;
  undoTo?: UndoTo;
};

type QueuedCommand = WriteAttempt & {
  expectedServerID: string | null;
  generation: number;
  request: (target: WriteTarget, record: AnnotationRecord) => LocalWrite;
  settle?: "re-read" | "drop";
  join?: HistoryJoin;
  gather?: GroupWrites;
  undoTo?: UndoTo;
  reapplied?: true;
  progress?: { answer: MutationState | null };
};

type WriteReadError = DatabaseRowsError | AnnotationLibraryUnresolved;

export type CreateOutcome =
  | { kind: "created"; annotationKey: string }
  | { kind: "failed"; failure: WriteFailure };

interface NewAnnotation {
  draft: Omit<AnnotationDraft, "parentKey">;
  group?: string;
  key?: NewAnnotationKey;
}

const createAnnotation = Effect.fnUntraced(function* (
  core: CoreState,
  attachmentKey: string,
  create: NewAnnotation,
): Effect.fn.Return<CreateOutcome, WriteReadError> {
  const progress: { answer: CreateOutcome | null } = { answer: null };
  const fiber = yield* FiberSet.run(
    core.fibers,
    counted(
      core,
      attachmentKey,
      sendCreate(core, attachmentKey, { ...create, progress }),
    ),
  );
  const exit = yield* Fiber.await(fiber);
  if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
    return (
      progress.answer ?? {
        kind: "failed",
        failure: { kind: "unknown-outcome" },
      }
    );
  }
  return yield* exit;
});

/** Zotero refuses version 0 for a key that it holds, as after a try whose answer was lost. */
const sendDraft = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: NewAnnotationKey,
  { attachmentKey, draft }: { attachmentKey: string; draft: AnnotationDraft },
) {
  const { key, groupID } = parseIndexedKey(annotationKey)!;
  const send = Effect.fnUntraced(function* (standing?: LocalApiAnnotation) {
    const version = standing?.version ?? 0;
    const reply = yield* core.localApi.authorizedSend(
      createRequest(
        { library: libraryParams({ groupID }), key, version },
        draft,
      ),
    );
    if ("failure" in reply) return reply;
    const made = readCreateResult(reply.value, {
      parentKey: attachmentKey,
      type: draft.type,
      standing,
    });
    return "failure" in made
      ? made
      : { value: { annotation: made.value, revision: reply.value.version } };
  });
  const sent = yield* send();
  if (!("failure" in sent) || sent.failure.kind !== "conflict") return sent;
  const standing = yield* core.localApi.readAnnotation(
    annotationKey,
    attachmentKey,
  );
  return "failure" in standing ? standing : yield* send(standing.value);
});

const sendCreate = Effect.fnUntraced(function* (
  core: CoreState,
  attachmentKey: string,
  {
    draft,
    group,
    key = core.newKey(attachmentKey),
    progress,
  }: NewAnnotation & { progress: { answer: CreateOutcome | null } },
): Effect.fn.Return<CreateOutcome, WriteReadError> {
  const parsed = parseIndexedKey(attachmentKey);
  if (!parsed) {
    return { kind: "failed", failure: { kind: "unknown-annotation" } };
  }
  const expectedSource = yield* compatibleApiSource(core, attachmentKey);
  if (!expectedSource) {
    return { kind: "failed", failure: { kind: "db-source" } };
  }
  if (!(yield* handOff(core, attachmentKey))) {
    return { kind: "failed", failure: { kind: "server-changed" } };
  }
  const whole = { ...draft, parentKey: parsed.key };
  if (writePosition(whole.position).length > MAX_POSITION_LENGTH) {
    yield* Effect.logDebug(
      "A selection's position is longer than Zotero accepts",
    ).pipe(Effect.annotateLogs({ attachmentKey }));
    return { kind: "failed", failure: { kind: "position-too-large" } };
  }

  const blocked = yield* writeBlocked(core, attachmentKey);
  if (blocked) return { kind: "failed", failure: blocked };

  const source = yield* compatibleApiSource(core, attachmentKey);
  const created = yield* sendDraft(core, key, { attachmentKey, draft: whole });
  progress.answer =
    "failure" in created
      ? { kind: "failed", failure: created.failure }
      : { kind: "created", annotationKey: created.value.annotation.key };
  if (!source || !(yield* sourceStillBound(core, attachmentKey, source))) {
    return { kind: "failed", failure: { kind: "server-changed" } };
  }
  if ("failure" in created) {
    yield* Effect.logDebug("Zotero did not confirm an annotation create").pipe(
      Effect.annotateLogs({ attachmentKey, failure: created.failure }),
    );
    yield* refresh(core, attachmentKey);
    return { kind: "failed", failure: created.failure };
  }

  const { annotation, revision } = created.value;
  const annotationKey = annotation.key;
  rememberAcknowledgedRevision(core, attachmentKey, revision);
  const record = fromLocalApi(annotation);
  if (
    !(yield* publishApiChange(
      core,
      { attachmentKey, source },
      { kind: "created", record },
    ))
  )
    return { kind: "failed", failure: { kind: "server-changed" } };
  yield* refresh(core, attachmentKey);
  yield* Effect.logDebug("Zotero created an annotation").pipe(
    Effect.annotateLogs({ attachmentKey, annotationKey, type: whole.type }),
  );
  const content = contentOf(record);
  if (content) {
    yield* recordExistence(
      core,
      { annotationKey, before: { content: null }, after: { content } },
      { attachmentKey, group },
    );
  }
  core.publish({ _tag: "annotations-changed", attachmentKey });
  return { kind: "created", annotationKey };
});

const patchColor = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  color: string,
) {
  return yield* recolor(core, annotationKey, { color });
});

const patchColors = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKeys: readonly string[],
  color: string,
) {
  return yield* groupWrite(
    core,
    { kind: "color", annotationKeys },
    (key, gather) => recolor(core, key, { color, gather }),
  );
});

const recolor = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  { color, gather }: { color: string; gather?: GroupWrites },
) {
  return yield* command(core, annotationKey, {
    write: "color",
    attempted: color,
    request: (target) => colorPatch(target, color),
    propose: () => ({ color: wireColor(color) }),
    ...(gather && { gather }),
  });
});

const patchComment = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  comment: string,
) {
  return yield* writeText(core, annotationKey, {
    field: "comment",
    value: comment,
  });
});

const writeText = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  {
    field,
    value,
    run,
    undoTo,
  }: { field: TextField; value: string; run?: WriteTurn; undoTo?: UndoTo },
) {
  const spec = TEXT_FIELD_SPECS[field];
  return yield* command(core, annotationKey, {
    write: field,
    attempted: value,
    request: (target) => spec.request(target, value),
    propose: () => spec.propose(value),
    run,
    undoTo,
  });
});

const patchGeometry = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  { edit, input }: { edit: GeometryEdit; input: GeometryInput },
) {
  if (writePosition(edit.position).length > MAX_POSITION_LENGTH) {
    yield* Effect.logDebug(
      "A Geometry Edit's position is longer than Zotero accepts",
    ).pipe(Effect.annotateLogs({ annotationKey }));
    return settle(core, annotationKey, {
      write: "geometry",
      state: {
        kind: "failed",
        failure: { kind: "position-too-large" },
      },
    });
  }
  const rawPosition = yield* decodePositionJson(
    writePosition(edit.position),
  ).pipe(cannotFail("writePosition writes the position as JSON text"));
  return yield* command(core, annotationKey, {
    write: "geometry",
    attempted: edit,
    input,
    request: (target, record) => geometryPatch(target, record.type, edit),
    propose: (record) => proposedGeometry(record, edit, rawPosition),
    ...(input === "keyboard" && {
      join: { input, at: yield* DateTime.now },
    }),
  });
});

const deleteAnnotation = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
) {
  return yield* erase(core, annotationKey);
});

const erase = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  gather?: GroupWrites,
) {
  if (yield* deletedAnnotation(core, annotationKey)) {
    yield* dropDrafts(core, annotationKey);
    return IDLE;
  }
  for (const field of TEXT_FIELDS) {
    const draft = yield* draftFor(core, field, annotationKey);
    if (draft) yield* cancelTextSave(core, field, draft);
  }
  return yield* command(core, annotationKey, {
    write: "delete",
    attempted: null,
    request: eraseRequest,
    settle: "drop",
    ...(gather && { gather }),
  });
});

const deleteAnnotations = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKeys: readonly string[],
) {
  return yield* groupWrite(
    core,
    { kind: "existence", annotationKeys },
    (key, gather) => erase(core, key, gather),
  );
});

const groupWrite = Effect.fnUntraced(function* <E>(
  core: CoreState,
  {
    kind,
    annotationKeys,
  }: { kind: GroupKind; annotationKeys: readonly string[] },
  write: (
    annotationKey: string,
    gather: GroupWrites,
  ) => Effect.Effect<MutationState, E>,
) {
  const locked = yield* firstHeldLockRefusal(core, annotationKeys, kind);
  if (locked)
    return annotationKeys.map((key): MutationState =>
      key === locked.annotationKey
        ? { kind: "failed", failure: locked.failure }
        : IDLE,
    );
  const gather: GroupWrites = { kind, writes: [] };
  const settled = yield* Effect.forEach(
    annotationKeys,
    (annotationKey) =>
      write(annotationKey, gather).pipe(
        recover(
          (cause) =>
            Effect.logWarning("A write of a group threw", cause).pipe(
              Effect.annotateLogs({ annotationKey }),
            ),
          Effect.succeed(UNKNOWN_OUTCOME),
        ),
      ),
    { concurrency: "unbounded" },
  );
  const byAttachment = Map.groupBy(
    gather.writes,
    (entry) => entry.attachmentKey,
  );
  for (const [attachmentKey, writes] of byAttachment)
    yield* recordGroup(core, annotationKeys, { attachmentKey, kind, writes });
  return settled;
});

const putBack = Effect.fnUntraced(function* (
  core: CoreState,
  deleted: DraftedAnnotation,
): Effect.fn.Return<MutationState, WriteRunFailed> {
  if (deleted.state === "keeping") return IDLE;
  const { serverID, lastKnown } = deleted;
  const draft = contentOf(withUnsavedWords(core, deleted));
  if (!draft)
    return { kind: "failed", failure: { kind: "unknown-annotation" } };
  const id = indexedID(serverID, lastKnown.key);
  core.drafted.set(id, { ...deleted, state: "keeping" });
  const made = yield* createAnnotation(core, lastKnown.parentKey, {
    draft,
  }).pipe(
    Effect.mapError((cause) => WriteRunFailed.make({ cause })),
    Effect.ensuring(
      Effect.sync(() => {
        if (isDeleted(core, id)) core.drafted.set(id, deleted);
      }),
    ),
  );
  if (made.kind === "failed") return made;
  yield* dropDrafts(core, lastKnown.key);
  return IDLE;
});

const retryWrite = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
) {
  const deleted = yield* deletedAnnotation(core, annotationKey);
  if (deleted) return yield* putBack(core, deleted);
  const standing = standingOutcome(core, annotationKey);
  if (standing?.kind !== "conflict") return standing ?? IDLE;
  const { conflict } = standing;
  switch (conflict.write) {
    case "color":
      return yield* patchColor(core, annotationKey, conflict.attempted ?? "");
    case "comment":
    case "text":
      return yield* writeText(core, annotationKey, {
        field: conflict.write,
        value: conflict.attempted ?? "",
      });
    case "delete":
      return yield* deleteAnnotation(core, annotationKey);
    case "geometry":
      return yield* patchGeometry(core, annotationKey, {
        edit: conflict.attempted,
        input: conflict.input,
      });
  }
});

const discardConflict = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
) {
  if (yield* deletedAnnotation(core, annotationKey)) {
    yield* dropDrafts(core, annotationKey);
    return;
  }
  const standing = standingOutcome(core, annotationKey);
  if (standing?.kind !== "conflict") return;
  yield* Effect.logDebug("A write conflict was discarded").pipe(
    Effect.annotateLogs({ annotationKey }),
  );
  settle(core, annotationKey, { write: standing.conflict.write, state: IDLE });
});

const command = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  command: Command,
): Effect.fn.Return<MutationState, WriteRunFailed> {
  const locked = yield* lockRefusal(core, annotationKey, command.write);
  if (locked) return { kind: "failed", failure: locked };
  const expectedServerID =
    (yield* core.localApi.demandSource)?.serverID ?? null;
  const generation = core.commandGeneration;
  const held = yield* sessionHolding(core, annotationKey);
  const proposal: PendingProposal | null =
    held && command.propose
      ? {
          annotationKey,
          attachmentKey: held.attachmentKey,
          serverID: expectedServerID,
          fields: command.propose(held.record),
        }
      : null;
  const queued = { expectedServerID, generation, ...command };
  const { client } = core.queries;
  const mutation: AnnotationMutation = client.getMutationCache().build(client, {
    mutationKey: [ANNOTATIONS, annotationKey, command.write],
    scope: { id: JSON.stringify([ANNOTATIONS, annotationKey]) },
    networkMode: "always",
    mutationFn: async () => {
      const progress: { answer: MutationState | null } = { answer: null };
      const send = runCommand(core, annotationKey, { ...queued, progress });
      const exit = await core.bridge.runPromiseExit(
        command.run ? command.run(send, mutation) : send,
      );
      return valueOr(exit, progress.answer ?? UNKNOWN_OUTCOME);
    },
  });
  core.pendingStates.set(mutation, {
    kind: "pending",
    write: command.write,
    ...("session" in command && command.session && { session: true }),
  });
  const operation = mutation.execute(proposal);
  const answer = Effect.tryPromise({
    try: () => operation,
    catch: (cause) => WriteRunFailed.make({ cause }),
  });
  core.operations.set(mutation, answer);
  if (proposal) {
    core.publish({
      _tag: "annotations-changed",
      attachmentKey: proposal.attachmentKey,
    });
  }
  core.publish({ _tag: "annotation-changed", annotationKey });
  const settled = () => {
    if (proposal) {
      core.publish({
        _tag: "annotations-changed",
        attachmentKey: proposal.attachmentKey,
      });
    }
    core.publish({ _tag: "annotation-changed", annotationKey });
  };
  void operation.then(settled, settled);
  return yield* counted(core, attachmentHolding(core, annotationKey), answer);
});

const runCommand: (
  core: CoreState,
  annotationKey: string,
  command: QueuedCommand,
) => Effect.Effect<MutationState, WriteReadError> = Effect.fnUntraced(
  function* (core, annotationKey, command) {
    const held = yield* writeHolding(core, annotationKey);
    if (held === "server-changed") {
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: { kind: "server-changed" },
        },
      });
    }
    if (command.generation !== core.commandGeneration) {
      return UNKNOWN_OUTCOME;
    }
    if (
      ((yield* core.localApi.demandSource)?.serverID ?? null) !==
      command.expectedServerID
    ) {
      return { kind: "failed", failure: { kind: "server-changed" } };
    }
    if (!held && (yield* deletedAnnotation(core, annotationKey))) {
      return { kind: "failed", failure: { kind: "not-found" } };
    }
    const parsed = parseIndexedKey(annotationKey);
    if (!held || !parsed) {
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: { kind: "unknown-annotation" },
        },
      });
    }
    if (!(yield* compatibleApiSource(core, held.attachmentKey))) {
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: { kind: "db-source" },
        },
      });
    }
    const { version } = held.record;
    if (version === null) {
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: { kind: "db-source" },
        },
      });
    }

    takeOver(core, annotationKey, command.write);
    const blocked = yield* writeBlocked(core, held.attachmentKey);
    if (blocked) {
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: blocked,
        },
      });
    }

    const request = command.request(
      { library: libraryParams(parsed), key: parsed.key, version },
      held.record,
    );
    const { endpoint } = request;
    const source = yield* compatibleApiSource(core, held.attachmentKey);
    if (command.progress) command.progress.answer = null;
    const reply = yield* core.localApi.authorizedSend(request);
    if (command.progress) {
      command.progress.answer =
        "failure" in reply ? { kind: "failed", failure: reply.failure } : IDLE;
    }
    if (
      !source ||
      !(yield* sourceStillBound(core, held.attachmentKey, source))
    ) {
      if (
        core.databaseBindings.get(held.attachmentKey)?.source.database
          .serverID !== source?.serverID
      ) {
        return { kind: "failed", failure: { kind: "server-changed" } };
      }
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: { kind: "server-changed" },
        },
      });
    }
    if ("failure" in reply) {
      yield* Effect.logDebug("Zotero refused a write").pipe(
        Effect.annotateLogs({
          annotationKey,
          endpoint,
          failure: reply.failure,
        }),
      );
      const refused = yield* writeRefused(core, held, {
        ...command,
        failure: reply.failure,
        source,
      });
      if (refused.kind === "re-apply" && !command.reapplied) {
        yield* Effect.logDebug(
          "A tag write applies its names again to fresh tags",
        ).pipe(Effect.annotateLogs({ annotationKey }));
        return yield* runCommand(core, annotationKey, {
          ...command,
          reapplied: true,
        });
      }
      const state: MutationState =
        refused.kind === "re-apply"
          ? { kind: "failed", failure: reply.failure }
          : refused;
      if (state.kind === "failed") {
        yield* refresh(core, held.attachmentKey);
        if (yield* deletedAnnotation(core, annotationKey)) return state;
      }
      leave(core, annotationKey, { write: command.write, state });
      if (state.kind === "conflict") {
        core.publish({
          _tag: "write-conflict",
          annotationKey,
          attachmentKey: held.attachmentKey,
        });
      }
      return state;
    }

    yield* Effect.logDebug("Zotero took a write").pipe(
      Effect.annotateLogs({ annotationKey, endpoint }),
    );
    rememberAcknowledgedRevision(core, held.attachmentKey, reply.value.version);
    const applied = yield* applyWrite(core, held, {
      write: command.write,
      settle: command.settle ?? "re-read",
    });
    if ("failure" in applied) {
      yield* refresh(core, held.attachmentKey);
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: applied.failure,
        },
      });
    }
    if (command.settle === "drop") {
      yield* dropDrafts(core, annotationKey);
    }
    if (
      !(yield* sourceStillBound(core, held.attachmentKey, source)) ||
      !(yield* publishApiChange(
        core,
        { attachmentKey: held.attachmentKey, source },
        applied.value,
      ))
    ) {
      return leave(core, annotationKey, {
        write: command.write,
        state: {
          kind: "failed",
          failure: { kind: "server-changed" },
        },
      });
    }
    yield* refresh(core, held.attachmentKey);
    if (command.gather) {
      command.gather.writes.push({
        attachmentKey: held.attachmentKey,
        before: held.record,
        applied: applied.value,
      });
    } else {
      const before = { ...held.record, ...command.undoTo };
      yield* recordStep(core, before, {
        attachmentKey: held.attachmentKey,
        applied: applied.value,
        join: command.join,
      });
    }
    core.publish({
      _tag: "annotations-changed",
      attachmentKey: held.attachmentKey,
    });
    return leave(core, annotationKey, { write: command.write, state: IDLE });
  },
);

function counted<A, E>(
  core: CoreState,
  attachmentKey: string | undefined,
  work: Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  if (attachmentKey === undefined) return work;
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      core.writesInFlight.set(
        attachmentKey,
        (core.writesInFlight.get(attachmentKey) ?? 0) + 1,
      );
    }),
    () => work,
    () => uncount(core, attachmentKey),
  );
}

const uncount = Effect.fnUntraced(function* (
  core: CoreState,
  attachmentKey: string,
) {
  const left = (core.writesInFlight.get(attachmentKey) ?? 1) - 1;
  if (left > 0) {
    core.writesInFlight.set(attachmentKey, left);
    return;
  }
  core.writesInFlight.delete(attachmentKey);
  if (yield* core.localApi.demandSource) {
    yield* letGo(core, attachmentKey);
    return;
  }
  yield* FiberSet.run(
    core.fibers,
    read(core, attachmentKey).pipe(
      recover(
        (cause) =>
          Effect.logDebug(
            "The database fallback after a write could not be read",
            cause,
          ).pipe(Effect.annotateLogs({ attachmentKey })),
        Effect.void,
      ),
    ),
  );
});

const lockRefusal = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
  verb: LockedVerb,
) {
  return (
    (yield* firstHeldLockRefusal(core, [annotationKey], verb))?.failure ?? null
  );
});

const firstHeldLockRefusal = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKeys: readonly string[],
  kind: LockedVerb | HistoryStep["kind"],
): Effect.fn.Return<{
  annotationKey: string;
  failure: LockedFailure;
} | null> {
  const verb: LockedVerb = kind === "existence" ? "delete" : kind;
  const found = yield* Effect.findFirstFilter(annotationKeys, (annotationKey) =>
    writeLock(core, annotationKey).pipe(
      Effect.map((lock) =>
        lock && lockRefuses(lock, verb)
          ? Result.succeed({ annotationKey, lock })
          : Result.fail(undefined),
      ),
    ),
  );
  const refused = Option.getOrNull(found);
  if (!refused) return null;
  const { annotationKey, lock } = refused;
  yield* Effect.logDebug("A lock refused a write").pipe(
    Effect.annotateLogs({ annotationKey, verb, reason: lock.reason }),
  );
  return { annotationKey, failure: { kind: "locked", reason: lock.reason } };
});

const writeLock = Effect.fnUntraced(function* (
  core: CoreState,
  annotationKey: string,
): Effect.fn.Return<AnnotationLock | null> {
  for (const [attachmentKey, locks] of core.locks) {
    const lock = locks.get(annotationKey);
    if (lock) return (yield* writeBlocked(core, attachmentKey)) ? null : lock;
  }
  return null;
});

const writeBlocked = Effect.fnUntraced(function* (
  core: CoreState,
  attachmentKey: string,
): Effect.fn.Return<WriteFailure | null> {
  const capability = yield* editingCapability(core, attachmentKey);
  return yield* blockedFailure(capability);
});

const blockedFailure = Effect.fnUntraced(function* (
  capability: EditingCapability,
): Effect.fn.Return<WriteFailure | null> {
  switch (capability.kind) {
    case "writable":
      return null;
    case "authorization-required":
    case "authorizing":
      return { kind: "unauthorized" };
    case "cooldown": {
      const now = yield* DateTime.now;
      return {
        kind: "cooldown",
        retryAfter: DateTime.distance(now, capability.retryAfter),
      };
    }
    case "read-only":
      if (
        capability.reason === "probing" ||
        capability.reason === "zotero-unavailable"
      )
        return { kind: "unreachable" };
      if (capability.reason === "invalid-response")
        return {
          kind: "invalid-response",
          issue: "Zotero response unavailable",
        };
      if (capability.reason === "group-read-only")
        return { kind: "library-read-only" };
      return { kind: capability.reason };
  }
});

const writeRefused = Effect.fnUntraced(function* (
  core: CoreState,
  held: HeldAnnotation,
  refusal: WriteAttempt & { failure: WriteFailure; source: LocalApiSource },
): Effect.fn.Return<MutationState | { kind: "re-apply" }, WriteReadError> {
  const { failure, source } = refusal;
  const annotationKey = held.record.key;
  if (failure.kind === "not-found") {
    yield* dropAttachment(core, held.attachmentKey, held.queryKey);
    return { kind: "failed", failure };
  }
  if (failure.kind !== "conflict") return { kind: "failed", failure };

  const fresh = yield* core.localApi.readAnnotation(
    annotationKey,
    held.attachmentKey,
  );
  if ("failure" in fresh) {
    yield* Effect.logDebug(
      "A conflicted annotation could not be read back",
    ).pipe(Effect.annotateLogs({ annotationKey, failure: fresh.failure }));
    yield* dropAttachment(core, held.attachmentKey, held.queryKey);
    return {
      kind: "failed",
      failure: fresh.failure.kind === "not-found" ? fresh.failure : failure,
    };
  }

  const record = fromLocalApi(fresh.value);
  if (
    !(yield* sourceStillBound(core, held.attachmentKey, source)) ||
    !(yield* publishApiChange(
      core,
      { attachmentKey: held.attachmentKey, source },
      { kind: "observed", record },
    ))
  ) {
    return { kind: "failed", failure: { kind: "server-changed" } };
  }
  yield* dropAttachment(core, held.attachmentKey, held.queryKey);

  if (refusal.write === "tags") return { kind: "re-apply" };
  const conflict = conflictOf(refusal, record);
  if (!conflict) {
    yield* Effect.logDebug(
      "A write conflict resolved to the value Zotero holds",
    ).pipe(Effect.annotateLogs({ annotationKey, write: refusal.write }));
    return IDLE;
  }
  return { kind: "conflict", conflict };
});

const applyWrite = Effect.fnUntraced(function* (
  core: CoreState,
  held: HeldAnnotation,
  {
    write,
    settle,
  }: {
    write: ConflictedWrite | "tags";
    settle: "re-read" | "drop";
  },
): Effect.fn.Return<{ value: ConfirmedWrite } | { failure: LocalApiFailure }> {
  const { queryKey, attachmentKey, record: sent } = held;
  const annotationKey = sent.key;
  if (settle === "drop") {
    return { value: { kind: "deleted", annotationKey } };
  }
  const fresh = yield* core.localApi.readAnnotation(
    annotationKey,
    attachmentKey,
  );
  if ("failure" in fresh) {
    yield* Effect.logDebug("A written annotation could not be read back").pipe(
      Effect.annotateLogs({ annotationKey, failure: fresh.failure }),
    );
    yield* core.queries.invalidate(queryKey);
    return fresh;
  }
  const record = fromLocalApi(fresh.value);
  return {
    value: {
      kind: "record",
      record,
      write: write === "delete" ? "color" : write,
    },
  };
});

const publishApiChange = Effect.fnUntraced(function* (
  core: CoreState,
  { attachmentKey, source }: { attachmentKey: string; source: LocalApiSource },
  confirmation: AnnotationConfirmation,
) {
  const previous = core.publishedLists.get(attachmentKey);
  if (
    !previous ||
    previous.source.kind !== "zotero-local-api" ||
    previous.source.serverID !== source.serverID
  )
    return false;
  const key = confirmationKey(confirmation);
  const annotations = previous.annotations.filter(
    (record) => record.key !== key,
  );
  if (confirmation.kind !== "deleted") {
    const index = previous.annotations.findIndex(
      (record) => record.key === key,
    );
    annotations.splice(
      index < 0 ? annotations.length : index,
      0,
      confirmation.record,
    );
  }
  const next = { ...previous, annotations };
  const confirmations = core.confirmedWrites.get(attachmentKey) ?? [];
  core.confirmedWrites.set(attachmentKey, [
    ...confirmations.filter((existing) => confirmationKey(existing) !== key),
    confirmation,
  ]);
  core.publishedLists.set(attachmentKey, next);
  core.publishedStatuses.set(attachmentKey, "fresh");
  if (confirmation.kind === "deleted") {
    yield* reconcileDrafts(
      core,
      { serverID: source.serverID, attachmentKey },
      annotations,
    );
  }
  yield* announceReadPixels(core, previous, next);
  return true;
});

function confirmationKey(confirmation: AnnotationConfirmation): string {
  return confirmation.kind === "deleted"
    ? confirmation.annotationKey
    : confirmation.record.key;
}

function conflictOf(
  attempt: Exclude<WriteAttempt, { write: "tags" }>,
  record: AnnotationRecord,
): WriteConflict | null {
  if (attempt.write === "geometry") {
    const fresh = { position: record.position, text: record.text };
    return sameStoredGeometry(attempt.attempted, fresh)
      ? null
      : {
          write: "geometry",
          attempted: attempt.attempted,
          input: attempt.input,
          fresh,
        };
  }
  if (attempt.write === "delete")
    return { write: "delete", attempted: null, fresh: null };
  const { write, attempted } = attempt;
  const fresh = freshValueOf(record, write);
  return resolvesSilently(write, attempted, fresh)
    ? null
    : { write, attempted, fresh };
}

const decodePositionJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

function proposedGeometry(
  record: AnnotationRecord,
  edit: GeometryEdit,
  rawPosition: Readonly<Record<string, unknown>>,
): ProposedFields {
  const position = parseAnnotationPosition(rawPosition, "application/pdf");
  const quotes = record.type === "highlight" || record.type === "underline";
  return {
    ...(position.kind !== "unknown" && { position }),
    sortIndex: edit.sortIndex,
    ...(quotes &&
      edit.text !== undefined && {
        text: edit.text === "" ? null : edit.text,
      }),
  };
}

export {
  UNKNOWN_OUTCOME,
  createAnnotation,
  patchColor,
  patchColors,
  patchComment,
  writeText,
  patchGeometry,
  deleteAnnotation,
  deleteAnnotations,
  retryWrite,
  discardConflict,
  command,
  lockRefusal,
  firstHeldLockRefusal,
  writeBlocked,
  blockedFailure,
};
export type { WriteReadError };
