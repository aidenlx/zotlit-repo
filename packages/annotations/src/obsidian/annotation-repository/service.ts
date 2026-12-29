import type { QuestionCounts } from "#core/unsent-annotation/question-counts.ts";
import type { NewAnnotationKey } from "#core/unsent-annotation/new-key.ts";
import type {
  AnnotationList,
  AnnotationRecord,
  AnnotationSource,
  AnnotationState,
  ClosedEdit,
  CreateOutcome,
  TagDraft,
  TextFieldDraft,
  UnsentStatus,
  WriteReadError,
  WriteRunFailed,
} from "#obsidian/annotation-repository/core/model.ts";
import type { Effect, Stream } from "effect";
import { Context } from "effect";

import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { SendCondition } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import type { EditingCapability } from "./capability.ts";
import type { HistoryOutcome } from "./history.ts";
import type {
  AnnotationDraft,
  GeometryEdit,
  GeometryInput,
  MutationState,
  QuestionState,
  TextField,
} from "./write.ts";

export { WriteRunFailed } from "#obsidian/annotation-repository/core/model.ts";
export type {
  DatabaseAnnotationSource,
  AnnotationSource,
  AnnotationRecord,
  AnnotationList,
  TextFieldDraft,
  TagDraft,
  AnnotationState,
  ClosedEdit,
  UnsentStatus,
  AnnotationRepositoryEvent,
  CreateOutcome,
  WriteReadError,
} from "#obsidian/annotation-repository/core/model.ts";
export type { EditingCapability } from "./capability.ts";
export type { LockReason } from "#core/annotation-repository/lock.ts";
export type { HistoryDirection, HistoryOutcome } from "./history.ts";
export type {
  AnnotationDraft,
  GeometryEdit,
  GeometryInput,
  MutationState,
  QuestionState,
  TextField,
  WriteConflict,
} from "./write.ts";

export type AnnotationRepositoryShape = {
  read(
    attachmentKey: string,
  ): Effect.Effect<AnnotationList | null, WriteReadError>;
  hold(attachmentKeys: Iterable<string>): Effect.Effect<Disposable>;
  refresh(attachmentKey: string): Effect.Effect<AnnotationList | null>;
  peek(attachmentKey: string): Effect.Effect<Held<AnnotationList> | null>;
  capabilityFor(attachmentKey: string): Effect.Effect<EditingCapability>;
  readonly capability: Effect.Effect<EditingCapability>;
  readonly probe: Effect.Effect<void>;
  mutationFor(annotationKey: string): Effect.Effect<QuestionState>;
  annotationState(annotationKey: string): Effect.Effect<AnnotationState>;
  /** The open questions of one PDF. Emits the present counts first. */
  questionCounts(attachmentKey: string): Stream.Stream<QuestionCounts>;
  textDraftFor(
    field: TextField,
    annotationKey: string,
  ): Effect.Effect<TextFieldDraft | null>;
  editTextField(
    field: TextField,
    annotationKey: string,
    text?: string,
  ): Effect.Effect<TextFieldDraft | null>;
  submitTextField(
    field: TextField,
    annotationKey: string,
    options?: { automatic?: boolean },
  ): Effect.Effect<MutationState, WriteRunFailed>;
  discardTextDraft(
    field: TextField,
    annotationKey: string,
  ): Effect.Effect<void>;
  retryTextDraft(
    field: TextField,
    annotationKey: string,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  keepBothComments(
    annotationKey: string,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  tagDraftFor(annotationKey: string): Effect.Effect<TagDraft | null>;
  editTags(
    annotationKey: string,
    names?: readonly string[],
  ): Effect.Effect<TagDraft | null>;
  typeTag(annotationKey: string, text: string): Effect.Effect<void>;
  submitTags(
    annotationKey: string,
    options?: { automatic?: boolean },
  ): Effect.Effect<MutationState, WriteRunFailed>;
  discardTagDraft(annotationKey: string): Effect.Effect<void>;
  readonly saveTyped: Effect.Effect<void>;
  closeEditor(
    field: TextField,
    annotationKey: string,
  ): Effect.Effect<ClosedEdit, WriteRunFailed>;
  closeTagEditor(annotationKey: string): Effect.Effect<void>;
  createAnnotation(
    attachmentKey: string,
    draft: Omit<AnnotationDraft, "parentKey">,
    options?: {
      /** Of the annotation that `typeNewAnnotation` keeps. */
      key?: NewAnnotationKey;
      group?: string;
    },
  ): Effect.Effect<CreateOutcome, WriteReadError>;
  /**
   * Keeps an annotation on the device while the user writes its first words.
   * Nothing shows or sends it before `createAnnotation` or the next start of the
   * app. `null`: it has no words.
   */
  typeNewAnnotation(
    attachmentKey: string,
    annotationKey: NewAnnotationKey,
    draft: Omit<AnnotationDraft, "parentKey"> | null,
  ): Effect.Effect<void>;
  patchColor(
    annotationKey: string,
    color: string,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  patchColors(
    annotationKeys: readonly string[],
    color: string,
  ): Effect.Effect<MutationState[]>;
  patchComment(
    annotationKey: string,
    comment: string,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  patchGeometry(
    annotationKey: string,
    edit: GeometryEdit,
    input: GeometryInput,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  deleteAnnotation(
    annotationKey: string,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  deleteAnnotations(
    annotationKeys: readonly string[],
  ): Effect.Effect<MutationState[]>;
  retryWrite(
    annotationKey: string,
  ): Effect.Effect<MutationState, WriteRunFailed>;
  discardConflict(
    annotationKey: string,
    asShown: AnnotationRecord,
  ): Effect.Effect<void>;
  openHistory(attachmentKey: string): Effect.Effect<void>;
  closeHistory(attachmentKey: string): Effect.Effect<void>;
  canUndo(attachmentKey: string): Effect.Effect<boolean>;
  canRedo(attachmentKey: string): Effect.Effect<boolean>;
  undo(
    attachmentKey: string,
  ): Effect.Effect<HistoryOutcome, WriteRunFailed | WriteReadError>;
  redo(
    attachmentKey: string,
  ): Effect.Effect<HistoryOutcome, WriteRunFailed | WriteReadError>;
  readonly annotationsChanged: Stream.Stream<string>;
  readonly excerptPixelsChanged: Stream.Stream<{
    record: AnnotationRecord;
    source: AnnotationSource;
  }>;
  readonly capabilityChanges: Stream.Stream<void>;
  /** Emits the present condition first. */
  readonly sendCondition: Stream.Stream<SendCondition>;
  readonly annotationChanged: Stream.Stream<string>;
  readonly historyChanged: Stream.Stream<string>;
  readonly writeConflicts: Stream.Stream<{
    annotationKey: string;
    attachmentKey: string;
    unsent?: UnsentStatus;
  }>;
};

export class AnnotationRepository extends Context.Service<
  AnnotationRepository,
  AnnotationRepositoryShape
>()("zotlit/annotation-repository/AnnotationRepository") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    AnnotationRepository: AnnotationRepository;
  }
}
