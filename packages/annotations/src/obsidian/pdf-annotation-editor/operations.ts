import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type { CopyInstant } from "#obsidian/annotation-repository/capability-copy.ts";
import type { CapabilityNotices } from "#obsidian/annotation-repository/notices.ts";
import type {
  AnnotationRepository,
  CreateOutcome,
  HistoryDirection,
  HistoryOutcome,
  WriteRunFailed,
} from "#obsidian/annotation-repository/service.ts";
import type {
  AnnotationDraft,
  GeometryInput,
  MutationState,
  WriteFailure,
} from "#obsidian/annotation-repository/write.ts";
import type { Scope } from "effect";
import {
  Cause,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Schema,
  Semaphore,
} from "effect";

import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type {
  PdfPosition,
  PdfTextStructure,
  Placement,
  PreviousAnnotation,
  TextSelection,
} from "@zotlit/pdf-structure";
import { alignPageLabel, computeSortIndex } from "@zotlit/pdf-structure";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import {
  logLevelEnabled,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

import type { EditablePosition } from "./geometry-edit.ts";
import type { ReaderSurfaceRegistry } from "./reader-surface-model.ts";
import { readerSurfaceRegistry } from "./reader-surface-model.ts";

import { historyOutcomeNotice } from "#obsidian/annotation-repository/actions.ts";
import {
  groupFailureMessages,
  writeFailureReason,
} from "#obsidian/annotation-repository/write.ts";

export type WriteRun = Fiber.Fiber<unknown, never>;

export type BindingWrites = <A>(
  effect: Effect.Effect<A>,
) => Fiber.Fiber<A, never>;

export const bindingWrites: Effect.Effect<BindingWrites, never, Scope.Scope> =
  Effect.map(
    Effect.flatMap(FiberSet.make(), (fibers) =>
      FiberSet.runtime(fibers)<never>(),
    ),
    (fork) => (effect) =>
      fork(
        effect.pipe(
          Effect.tapCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logError("A PDF view's write died").pipe(
                  Effect.annotateLogs({ error: Cause.squash(cause) }),
                  withLogCategory("pdf-annotation-editor"),
                ),
          ),
        ),
      ),
  );

export const bindingResources: Effect.Effect<
  { readonly registry: ReaderSurfaceRegistry; readonly writes: BindingWrites },
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const registry = yield* readerSurfaceRegistry;
  const writes = yield* bindingWrites;
  return { registry, writes };
});

export function settledOf(
  bridge: Pick<EffectBridge, "runPromiseExit">,
  run: WriteRun | null,
): Promise<void> {
  return run
    ? bridge.runPromiseExit(Fiber.await(run)).then(() => undefined)
    : Promise.resolve();
}

export const reportBlockedEdit = Effect.fn(
  "PdfAnnotationEditor.reportBlockedEdit",
)(function* (
  annotations: Pick<AnnotationRepository["Service"], "probe">,
  report: () => void,
) {
  yield* annotations.probe;
  report();
});

class PdfStructureReadError extends Schema.TaggedError<
  PdfStructureReadError,
  { readonly brand: unique symbol }
>()("PdfStructureReadError", { cause: Schema.Defect() }) {}

export type MarkPlace = Pick<AnnotationDraft, "sortIndex" | "pageLabel">;

export interface PlaceRead {
  /** `null`: the document is closed. */
  readonly structure: PdfTextStructure | null;
  readonly previous: readonly PreviousAnnotation[];
  /** Stands in when the document cannot be read. */
  readonly known?: MarkPlace;
}

const readPlace = (
  position: PdfPosition,
  { structure, previous, known }: PlaceRead,
): Effect.Effect<MarkPlace, PdfStructureReadError> => {
  const read = Effect.tryPromise({
    try: async () => {
      if (!structure) throw new Error("The PDF is closed");
      const [sortIndex, pageLabel] = await Promise.all([
        structure.sortIndex(position),
        structure.pageLabel(position.pageIndex, previous),
      ]);
      return { sortIndex, pageLabel };
    },
    catch: (cause) => PdfStructureReadError.make({ cause }),
  });
  return known ? Effect.orElseSucceed(read, () => known) : read;
};

export const landPlace = (
  position: PdfPosition,
  read: PlaceRead,
  land: (place: MarkPlace) => void,
): Effect.Effect<void> =>
  readPlace(position, read).pipe(
    Effect.map((place) => land(place)),
    Effect.ignore,
  );

/** The place until the text of the page and the Page Labels are read. */
export const placeWithNoText = (
  position: PdfPosition,
  [x1 = 0, y1 = 0, x2 = 0, y2 = 0]: readonly number[] = [],
): MarkPlace => {
  const { pageIndex } = position;
  const page = { pageIndex, viewBox: [x1, y1, x2, y2], chars: [] } as const;
  return {
    sortIndex: computeSortIndex(page, position),
    pageLabel: alignPageLabel([], pageIndex, []),
  };
};

class CreateSeamError extends Schema.TaggedError<
  CreateSeamError,
  { readonly brand: unique symbol }
>()("CreateSeamError", { cause: Schema.Defect() }) {}

const UNKNOWN_OUTCOME = {
  kind: "failed",
  failure: { kind: "unknown-outcome" },
} as const satisfies MutationState;

export type CreateWrite = Effect.Effect<string | null>;

export interface CreateFailure {
  readonly reason: string;
  readonly mayHaveArrived: boolean;
}

export interface CreateSeam {
  created: (annotationKey: string) => void;
  failed: (failure: CreateFailure) => void;
  end: (annotationKey: string | null) => void;
  now: () => CopyInstant;
}

export const createMark = Effect.fn("PdfAnnotationEditor.createMark")(
  function* (
    annotations: Pick<
      AnnotationRepository["Service"],
      "createAnnotation" | "hold"
    >,
    {
      attachmentKey,
      place,
      draft,
      key,
      group,
      uninterruptible = false,
    }: {
      attachmentKey: string;
      place: PlaceRead;
      draft: Omit<AnnotationDraft, "parentKey" | "sortIndex" | "pageLabel"> & {
        position: PdfPosition;
      };
      /** The device has the words of `draft` under this key. */
      key?: NewAnnotationKey;
      group?: string;
      uninterruptible?: boolean;
    },
    seam: CreateSeam,
  ) {
    const failed = (failure: WriteFailure) =>
      seam.failed({
        reason: writeFailureReason(failure, seam.now()),
        mayHaveArrived: failure.kind === "unknown-outcome",
      });
    let createdKey: string | null = null;
    return yield* Effect.uninterruptibleMask((restore) => {
      const send = Effect.gen(function* () {
        const reading = readPlace(draft.position, place);
        const read = yield* uninterruptible ? reading : restore(reading);
        return yield* annotations.createAnnotation(
          attachmentKey,
          { ...draft, ...read },
          { key, group },
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("An Annotation was not created").pipe(
            Effect.annotateLogs({ type: draft.type, error }),
            withLogCategory("pdf-annotation-editor"),
            Effect.as<CreateOutcome>(UNKNOWN_OUTCOME),
          ),
        ),
      );
      return Effect.acquireUseRelease(
        annotations.hold([attachmentKey]),
        () =>
          Effect.flatMap(send, (outcome) => {
            if (outcome.kind === "failed") {
              failed(outcome.failure);
              return Effect.succeed(null);
            }
            const created = outcome.annotationKey;
            createdKey = created;
            return Effect.try({
              try: () => seam.created(created),
              catch: (cause) => CreateSeamError.make({ cause }),
            }).pipe(
              Effect.catch((error) =>
                Effect.logWarning("An Annotation create did not finish").pipe(
                  Effect.annotateLogs({ type: draft.type, error: error.cause }),
                  withLogCategory("pdf-annotation-editor"),
                ),
              ),
              Effect.as(created),
            );
          }),
        (held, exit) =>
          Effect.sync(() => {
            if (
              createdKey === null &&
              Exit.isFailure(exit) &&
              !Cause.hasInterruptsOnly(exit.cause)
            )
              failed(UNKNOWN_OUTCOME.failure);
            seam.end(createdKey);
            held[Symbol.dispose]();
          }),
      );
    });
  },
);

export const oneAtATime = (): Semaphore.Semaphore => Semaphore.makeUnsafe(1);

export const queued = <A>(
  queue: Semaphore.Semaphore,
  make: () => Effect.Effect<A> | null,
): Effect.Effect<A | void> =>
  queue.withPermits(1)(Effect.suspend(() => make() ?? Effect.void));

export type PlaceOutcome =
  | { readonly kind: "placed"; readonly placement: Placement }
  | { readonly kind: "unplaced" }
  | { readonly kind: "unreadable" };

export const placeSelection = Effect.fn("PdfAnnotationEditor.placeSelection")(
  function* (
    structure: PdfTextStructure,
    selection: TextSelection,
    land: (outcome: PlaceOutcome) => void,
  ) {
    const pageIndexes = selection.pages.map(({ pageIndex }) => pageIndex);
    const outcome = yield* captureText(structure, selection).pipe(
      Effect.map((placement): PlaceOutcome =>
        placement ? { kind: "placed", placement } : { kind: "unplaced" },
      ),
      Effect.catchTag("PdfStructureReadError", (error) =>
        Effect.logWarning(
          "Could not read the characters under a text selection",
        ).pipe(
          Effect.annotateLogs({ error, pageIndexes }),
          withLogCategory("pdf-annotation-editor"),
          Effect.as<PlaceOutcome>({ kind: "unreadable" }),
        ),
      ),
    );
    if (outcome.kind === "unplaced")
      yield* Effect.logWarning(
        "Text selection maps onto no character of its pages",
      ).pipe(
        Effect.annotateLogs({ pageIndexes, pointer: selection.pointer }),
        withLogCategory("pdf-annotation-editor"),
      );
    else if (outcome.kind === "placed" && logLevelEnabled("debug"))
      yield* Effect.logDebug("Text selection placed").pipe(
        Effect.annotateLogs({
          pageIndexes,
          via: outcome.placement.via,
          trimmed: outcome.placement.trimmed,
          moved: outcome.placement.visible !== null,
        }),
        withLogCategory("pdf-annotation-editor"),
      );
    land(outcome);
  },
);

/** Runs `next` once `run`, a write still in flight, has ended. */
export const afterRun = <A, E, R>(
  run: WriteRun | null,
  next: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  run ? Effect.andThen(Fiber.await(run), next) : next;

export const landAfter = (
  run: WriteRun | null,
  land: () => void,
): Effect.Effect<void> => afterRun(run, Effect.sync(land));

export const captureText = Effect.fn("PdfAnnotationEditor.captureText")(
  (structure: PdfTextStructure, selection: TextSelection) =>
    Effect.tryPromise({
      try: () => structure.placeText(selection),
      catch: (cause) => PdfStructureReadError.make({ cause }),
    }),
);

export const saveGeometry = Effect.fn("PdfAnnotationEditor.saveGeometry")(
  function* (
    annotations: Pick<AnnotationRepository["Service"], "patchGeometry">,
    notifier: Pick<Notifier["Service"], "show">,
    {
      readSortIndex,
      key,
      proposal,
      text,
      input,
      end,
      now,
      message,
    }: {
      readSortIndex: (position: PdfPosition) => Promise<string | null>;
      key: string;
      proposal: EditablePosition;
      text?: string;
      input: GeometryInput;
      end: () => void;
      now: () => CopyInstant;
      message: FailureMessage;
    },
  ) {
    const save = Effect.fnUntraced(function* (
      restore: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>,
    ) {
      const sortIndex = yield* restore(
        Effect.tryPromise({
          try: () => readSortIndex(proposal),
          catch: (cause) => PdfStructureReadError.make({ cause }),
        }),
      );
      if (sortIndex === null) return { kind: "idle" } as const;
      end();
      return yield* annotations.patchGeometry(
        key,
        { position: proposal, sortIndex, ...(text !== undefined && { text }) },
        input,
      );
    });
    return yield* Effect.uninterruptibleMask((restore) =>
      reportWrite(
        notifier,
        save(restore).pipe(
          Effect.catchTag(
            ["PdfStructureReadError", "WriteRunFailed"],
            (error) =>
              Effect.logWarning(
                "An Annotation geometry edit did not finish",
              ).pipe(
                Effect.annotateLogs({ error }),
                withLogCategory("pdf-annotation-editor"),
                Effect.as<MutationState>(UNKNOWN_OUTCOME),
              ),
          ),
        ),
        { verb: "edit", now, message },
      ),
    ).pipe(Effect.ensuring(Effect.sync(end)));
  },
);

type FailureMessage = (failure: WriteFailure, now: CopyInstant) => string;

export const reportWrites = Effect.fn("PdfAnnotationEditor.reportWrites")(
  function* <E>(
    notifier: Pick<Notifier["Service"], "show">,
    send: Effect.Effect<readonly MutationState[], E>,
    {
      verb,
      now,
      message,
    }: { verb: string; now: () => CopyInstant; message?: FailureMessage },
  ) {
    const exit = yield* Effect.exit(send);
    if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause))
      return yield* Effect.failCause(exit.cause);
    if (Exit.isFailure(exit))
      yield* Effect.logWarning("A write failed before Zotero answered").pipe(
        Effect.annotateLogs({ verb, error: Cause.squash(exit.cause) }),
        withLogCategory("pdf-annotation-editor"),
      );
    const outcomes = Exit.isSuccess(exit) ? exit.value : [UNKNOWN_OUTCOME];
    for (const text of groupFailureMessages(outcomes, now(), message))
      yield* notifier.show(text);
    return outcomes;
  },
);

export const reportWrite = <E>(
  notifier: Pick<Notifier["Service"], "show">,
  write: Effect.Effect<MutationState, E>,
  options: { verb: string; now: () => CopyInstant; message?: FailureMessage },
) =>
  reportWrites(
    notifier,
    Effect.map(write, (state) => [state]),
    options,
  );

export const closeCommentEditor = (
  annotations: Pick<AnnotationRepository["Service"], "closeEditor">,
  { tellClosedEdit }: Pick<CapabilityNotices["Service"], "tellClosedEdit">,
  annotationKey: string,
) =>
  Effect.flatMap(annotations.closeEditor("comment", annotationKey), (closed) =>
    tellClosedEdit(annotationKey, closed),
  );

export const logReportFailure = <A, E>(report: Effect.Effect<A, E>) =>
  report.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) =>
        Effect.logWarning("An Annotation write report failed", cause).pipe(
          withLogCategory("pdf-annotation-editor"),
        ),
    ),
  );

export const recolorMarks = (
  annotations: Pick<
    AnnotationRepository["Service"],
    "patchColor" | "patchColors"
  >,
  annotationKeys: readonly string[],
  color: string,
): Effect.Effect<readonly MutationState[], WriteRunFailed> => {
  const [first] = annotationKeys;
  if (first === undefined) return Effect.succeed([]);
  return annotationKeys.length === 1
    ? Effect.map(annotations.patchColor(first, color), (state) => [state])
    : annotations.patchColors(annotationKeys, color);
};

export const eraseMarks = (
  annotations: Pick<
    AnnotationRepository["Service"],
    "deleteAnnotation" | "deleteAnnotations"
  >,
  annotationKeys: readonly string[],
): Effect.Effect<readonly MutationState[], WriteRunFailed> => {
  const [first] = annotationKeys;
  if (first === undefined) return Effect.succeed([]);
  return annotationKeys.length === 1
    ? Effect.map(annotations.deleteAnnotation(first), (state) => [state])
    : annotations.deleteAnnotations(annotationKeys);
};

export const stepMarkHistory = Effect.fn("PdfAnnotationEditor.stepHistory")(
  function* (
    annotations: Pick<AnnotationRepository["Service"], "undo" | "redo">,
    notifier: Pick<Notifier["Service"], "show">,
    {
      attachmentKey,
      direction,
      now,
    }: {
      attachmentKey: string;
      direction: HistoryDirection;
      now: () => CopyInstant;
    },
  ) {
    const outcome = yield* Effect.uninterruptible(
      (direction === "undo"
        ? annotations.undo(attachmentKey)
        : annotations.redo(attachmentKey)
      ).pipe(
        recover(
          (cause) =>
            Effect.logWarning(
              "A History Step failed before Zotero answered",
            ).pipe(
              Effect.annotateLogs({ direction, error: Cause.squash(cause) }),
              withLogCategory("pdf-annotation-editor"),
            ),
          Effect.succeed<HistoryOutcome>(UNKNOWN_OUTCOME),
        ),
      ),
    );
    const notice = historyOutcomeNotice(outcome, now());
    if (notice !== null) yield* notifier.show(notice);
    return outcome;
  },
);

export const pressHistory = Effect.fn("PdfAnnotationEditor.pressHistory")(
  function* (
    presses: Semaphore.Semaphore,
    step: Effect.Effect<HistoryOutcome>,
    land: (outcome: HistoryOutcome) => Promise<void> | void,
  ) {
    yield* presses.withPermits(1)(
      Effect.flatMap(step, (outcome) =>
        Effect.promise(async () => land(outcome)),
      ),
    );
  },
);

export const readMarks = (
  annotations: Pick<AnnotationRepository["Service"], "read">,
  attachmentKey: string,
  path: string | null,
) =>
  annotations.read(attachmentKey).pipe(
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logWarning(
            "Failed to read the annotations of an open PDF",
          ).pipe(
            Effect.annotateLogs({
              error: Cause.squash(cause),
              path,
              attachmentKey,
            }),
            withLogCategory("pdf-annotation-editor"),
          ),
    ),
  );
