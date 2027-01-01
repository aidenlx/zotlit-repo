import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import type { ExcerptOutcomeScope } from "#obsidian/excerpt-image/outcome-scope.ts";
import { Context, Effect } from "effect";
import type { TFile } from "obsidian";

import type { AnnotationResolvers, TemplateLink } from "@zotlit/db";
import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type {
  ZoteroDownloadCancelled,
  ZoteroFileRefusal,
  ZoteroImageSubject,
} from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import type { ZoteroFileRecord } from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

export type ExcerptPreparationReads = Pick<
  ZoteroReadsApi,
  | "AttachmentFile"
  | "AttachmentsByKeys"
  | "AttachmentSyncStates"
  | "DatabaseIdentity"
  | "Libraries"
>;

export type ExcerptPrepareError =
  | Effect.Error<
      ReturnType<ExcerptPreparationReads[keyof ExcerptPreparationReads]>
    >
  | VaultError
  | ZoteroDownloadCancelled;

export interface ExcerptDrafts<E = never> {
  hasDraft(): boolean;
  readonly prepare: Effect.Effect<void, E>;
  refusals(): readonly ZoteroFileRefusal[];
  /**
   * Zotero can shorten the name of a file while it downloads the file for these
   * drafts. The data of the text is from before that.
   */
  fileNameAfterDownload(attachmentKey: string): string | undefined;
}

export const renderUntilNoDrafts = Effect.fnUntraced(function* <A, E, R, E2>(
  excerpts: Pick<ExcerptDrafts<E2>, "hasDraft" | "prepare">,
  render: Effect.Effect<A, E, R>,
) {
  for (;;) {
    const rendered = yield* Effect.result(render);
    if (!excerpts.hasDraft()) return yield* Effect.fromResult(rendered);
    yield* excerpts.prepare;
  }
});

export interface PreparedExcerpts extends ExcerptDrafts<ExcerptPrepareError> {
  readonly plannedImages: () => readonly ZoteroImageSubject[];
  annotationImageLink: AnnotationResolvers["annotationImageLink"];
  /**
   * Changes other notes and puts files in the trash, so only a write runs it,
   * after the note has its new text.
   */
  readonly replaceOldImages: Effect.Effect<void>;
}

export interface NoteExcerptOptions {
  reads: ExcerptPreparationReads;
  notePath: string;
  settings: Readonly<Settings>;
  previousNote?: TFile;
  outcomes?: ExcerptOutcomeScope;
  preview?: boolean;
}

export interface CardExcerptOptions {
  annotation: AnnotationRecord;
  request: ExcerptRequest | null;
  syncedPdfMd5: string | null;
  record: ZoteroFileRecord;
  settings: Readonly<Settings>;
  notePath: string;
  valid: Effect.Effect<boolean>;
}

export interface PreparedCardExcerpt extends ExcerptDrafts<ZoteroDownloadCancelled> {
  helper: TemplateLink | null;
}

export class ExcerptPreparation extends Context.Service<
  ExcerptPreparation,
  {
    forNote(options: NoteExcerptOptions): Effect.Effect<PreparedExcerpts>;
    forCard(options: CardExcerptOptions): Effect.Effect<PreparedCardExcerpt>;
  }
>()("zotlit/excerpt-image/ExcerptPreparation") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    ExcerptPreparation: ExcerptPreparation;
  }
}
