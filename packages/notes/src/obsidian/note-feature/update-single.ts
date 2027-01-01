import type { Context } from "effect";
import { Effect, Schema } from "effect";
import type { App, TFile } from "obsidian";

import { failureWithHelp } from "@zotlit/obsidian-kit/failure-notice.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { withProgress } from "@zotlit/obsidian-kit/notifier.ts";
import type {
  NoticeMessage,
  Notifier,
  ProgressCopy,
} from "@zotlit/obsidian-kit/notifier.ts";
import { profileRecoveryNotice } from "@zotlit/obsidian-kit/profile-recovery.ts";
import { exitOver, valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { FileExists } from "@zotlit/plugin-kernel/vault-errors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ZoteroFilesRefused } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { refusedFilesNotice } from "@zotlit/plugin-services/obsidian/zotero-files/notice.ts";

import type { InteractiveCreationPorts } from "./creation-view.ts";
import { plainNoteError } from "./errors.ts";
import { NoteFeature } from "./service.ts";
import type {
  CreateNoteResult,
  NoteOperationDiagnostic,
  UpdateResult,
  UpdateScope,
} from "./types.ts";
import type { UpdateNoteOptions } from "./write-pipeline.ts";

import { EmptyFilenameError } from "#core/note-feature/filename.ts";
import {
  isInertTemplateError,
  removedTemplateField,
} from "#core/template/errors.ts";
import { missingPartialNotice } from "#obsidian/template/workbench-recovery.ts";

export interface UpdateNoteCopy extends ProgressCopy<UpdateResult> {
  readonly loading: string;
  readonly success: (result: UpdateResult) => NoticeMessage;
  readonly error: (error: unknown) => NoticeMessage;
}

export const operationFailure = (
  title: string,
  error: unknown,
): NoticeContent => {
  if (Schema.is(ZoteroFilesRefused)(error))
    return refusedFilesNotice(title, error);
  if (isInertTemplateError(error)) return { title, lines: [error.message] };
  const removed = removedTemplateField(error);
  if (removed === undefined) return failureWithHelp(title);
  const { field, replacement } = removed;
  return {
    title,
    lines: [
      m.template_removed_field({ field }),
      m.template_removed_field_suggestion({ replacement }),
    ],
  };
};

export function renderFailureNotice(
  title: string,
  failure: unknown,
  options: { app?: App },
): NoticeMessage {
  const cause = plainNoteError(failure);
  return missingPartialNotice(cause, options) ?? operationFailure(title, cause);
}

type NoticePorts = Pick<InteractiveCreationPorts, "app" | "recoveryApp">;

export function updateNoteToast(
  scope: UpdateScope,
  ports: NoticePorts,
): UpdateNoteCopy {
  const diagnosticContent = (diagnostic: NoteOperationDiagnostic) =>
    noteOperationDiagnosticContent(ports, diagnostic);
  const error = (failure: unknown) =>
    renderFailureNotice(m.notice_update_note_failed(), failure, {
      app: ports.recoveryApp,
    });
  if (scope === "metadata") {
    return {
      loading: m.notice_updating_note_metadata(),
      success: (result) =>
        result.diagnostic
          ? diagnosticContent(result.diagnostic)
          : m.notice_updated_note_metadata(),
      error,
    };
  }
  return {
    loading: m.notice_updating_note(),
    success: (result) =>
      result.diagnostic
        ? diagnosticContent(result.diagnostic)
        : result.bodyUpdated
          ? m.notice_updated_note()
          : m.notice_updated_note_no_managed_block(),
    error,
  };
}

export interface BatchUpdateNotices {
  readonly updateToast: (scope: UpdateScope) => UpdateNoteCopy;
  readonly createToast: ProgressCopy<CreateNoteResult>;
  readonly runFailed: (error: unknown) => NoticeMessage;
}

export function batchUpdateNotices(app: App): BatchUpdateNotices {
  const ports = { app, recoveryApp: app };
  return {
    updateToast: (scope) => updateNoteToast(scope, ports),
    createToast: createNoteToast(ports, plainNoteError),
    runFailed: (error) =>
      renderFailureNotice(m.batch_update_run_failed(), error, { app }),
  };
}

export const updateWithNotice = Effect.fnUntraced(function* (
  file: TFile,
  options: UpdateNoteOptions,
  copy: ProgressCopy<UpdateResult>,
) {
  yield* withProgress(
    (yield* NoteFeature).updateNote(file, options),
    copy,
  ).pipe(recover(() => Effect.void, Effect.void));
});

interface UpdateNoteActionOptions {
  readonly itemKey: string;
  readonly scope: UpdateScope;
}

export type UpdateNoteAction = (
  file: TFile,
  options: UpdateNoteActionOptions,
) => Promise<void>;

export const updateNote = Effect.fn("NoteActions.updateNote")(function* (
  ports: NoticePorts,
  file: TFile,
  { itemKey, scope }: UpdateNoteActionOptions,
) {
  yield* updateWithNotice(
    file,
    { indexedKey: itemKey, scope },
    updateNoteToast(scope, ports),
  );
});

export function bindUpdateNote(
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">,
  context: Context.Context<NoteFeature | Notifier>,
  ports: NoticePorts,
): UpdateNoteAction {
  const runExit = exitOver(bridge, context);
  return async (file, options) =>
    valueOr(await runExit(updateNote(ports, file, options)), undefined);
}

interface CreateNoticeOptions extends NoticePorts {
  readonly created?: (file: TFile) => string;
}

export const createWithNotice = Effect.fnUntraced(function* <E, R>(
  create: Effect.Effect<CreateNoteResult, E, R>,
  options: CreateNoticeOptions,
) {
  const result = yield* withProgress(
    create,
    createNoteToast(options, plainNoteError),
  ).pipe(recover(() => Effect.void, Effect.void));
  return result?.outcome === "created" ? result.file : null;
});

export function createNoteToast(
  options: CreateNoticeOptions,
  plainError: (error: unknown) => unknown = (error) => error,
): ProgressCopy<CreateNoteResult> & {
  success: (result: CreateNoteResult) => NoticeMessage;
  error: (error: unknown) => NoticeMessage;
} {
  return {
    loading: m.notice_creating_note(),
    success: (result) => createNoteSuccessNotice(result, options),
    error: (error) => {
      const e = plainError(error);
      return (
        missingPartialNotice(e, { app: options.recoveryApp }) ??
        (Schema.is(FileExists)(e)
          ? m.notice_create_note_name_taken({ path: e.path })
          : Schema.is(EmptyFilenameError)(e)
            ? e.message
            : operationFailure(m.notice_create_note_failed(), e))
      );
    },
  };
}

function createNoteSuccessNotice(
  result: CreateNoteResult,
  options: CreateNoticeOptions,
): NoticeMessage {
  if (result.outcome === "created" && options.created)
    return options.created(result.file);
  if (
    result.outcome === "refused" &&
    (result.diagnostic.code === "unknown-literature-note-profile" ||
      result.diagnostic.code === "literature-note-template-conversion-required")
  )
    return noteOperationDiagnosticContent(options, result.diagnostic);
  return createNoteNotice(result);
}

export function createNoteNotice(result: CreateNoteResult): string {
  if (result.outcome === "created") return m.notice_created_note();
  const { diagnostic } = result;
  switch (diagnostic.code) {
    case "literature-note-exists":
      return m.notice_create_note_exists({ path: diagnostic.paths[0] });
    case "duplicate-literature-notes":
      return m.notice_create_note_duplicates({
        paths: diagnostic.paths.join(", "),
      });
    case "unknown-literature-note-profile":
    case "literature-note-profile-conflict":
    case "missing-literature-note-template":
    case "literature-note-template-conversion-required":
    case "managed-frontmatter-refused":
    case "literature-note-key-changed":
    case "literature-note-profile-changed":
      return noteOperationDiagnosticNotice(diagnostic);
  }
}

export function noteOperationDiagnosticNotice(
  diagnostic: NoteOperationDiagnostic,
): string {
  switch (diagnostic.code) {
    case "unknown-literature-note-profile":
      return m.notice_literature_note_profile_unknown({
        stamp: diagnostic.stamp,
      });
    case "literature-note-profile-conflict":
      return m.notice_literature_note_profile_conflict();
    case "missing-literature-note-template":
      return m.notice_literature_note_template_missing({
        document: diagnostic.document,
      });
    case "literature-note-template-conversion-required":
      return m.notice_literature_note_template_conversion_required();
    case "managed-frontmatter-refused":
      return m.notice_managed_frontmatter_refused({
        failures: diagnostic.failures
          .map(({ message, hint }) => `${message} ${hint}`)
          .join(" "),
      });
    case "literature-note-key-changed":
      return m.notice_literature_note_key_changed();
    case "literature-note-profile-changed":
      return m.notice_literature_note_profile_changed();
  }
}

export function noteOperationDiagnosticContent(
  { app, recoveryApp }: NoticePorts,
  diagnostic: NoteOperationDiagnostic,
): NoticeMessage {
  switch (diagnostic.code) {
    case "unknown-literature-note-profile":
      return profileRecoveryNotice(app, diagnostic);
    case "literature-note-template-conversion-required":
      return recoveryApp
        ? noteOperationDiagnosticNotice(diagnostic)
        : m.notice_literature_note_template_conversion_needs_computer();
    default:
      return noteOperationDiagnosticNotice(diagnostic);
  }
}

export function duplicateLiteratureNoteWarning(
  notes: readonly Pick<TFile, "path">[],
): string | null {
  if (notes.length < 2) return null;
  return m.notice_duplicate_literature_notes({
    paths: notes.map((file) => file.path).join(", "),
    selected: notes[0]!.path,
  });
}

export function resolveLiteratureNoteWithWarning(
  notes: readonly TFile[],
): TFile | undefined {
  const warning = duplicateLiteratureNoteWarning(notes);
  if (warning) new BaseNotice(warning);
  return notes[0];
}
