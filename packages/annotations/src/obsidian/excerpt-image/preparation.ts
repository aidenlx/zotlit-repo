import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type {
  ExcerptRequest,
  ExcerptSummary,
} from "#obsidian/excerpt-image/contract.ts";
import type { ExcerptOutcomeScope } from "#obsidian/excerpt-image/outcome-scope.ts";
import type { Effect } from "effect";
import { Context } from "effect";
import type { TFile } from "obsidian";

import type { AnnotationResolvers, TemplateLink } from "@zotlit/db";
import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

export function collectExcerptSummary(): {
  add: (summary: ExcerptSummary) => void;
  total: () => ExcerptSummary | undefined;
} {
  const total: ExcerptSummary = { zotero: 0, unchecked: 0, unavailable: 0 };
  return {
    add(summary) {
      total.zotero += summary.zotero;
      total.unchecked += summary.unchecked;
      total.unavailable += summary.unavailable;
      if (summary.notRefreshed !== undefined && summary.notRefreshed !== 0)
        total.notRefreshed = (total.notRefreshed ?? 0) + summary.notRefreshed;
    },
    total: () => nonEmptySummary(total),
  };
}

export const nonEmptySummary = (
  summary: ExcerptSummary,
): ExcerptSummary | undefined =>
  summary.zotero !== 0 ||
  summary.unchecked !== 0 ||
  summary.unavailable !== 0 ||
  (summary.notRefreshed !== undefined && summary.notRefreshed !== 0)
    ? summary
    : undefined;

export type ExcerptPreparationReads = Pick<
  ZoteroReadsApi,
  "AttachmentsByKeys" | "DatabaseIdentity" | "Libraries"
>;

export type ExcerptPrepareError =
  | Effect.Error<
      ReturnType<ExcerptPreparationReads[keyof ExcerptPreparationReads]>
    >
  | VaultError;

export interface PreparedExcerpts {
  annotationImageLink: AnnotationResolvers["annotationImageLink"];
  readonly prepare: Effect.Effect<void, ExcerptPrepareError>;
  summary(): ExcerptSummary;
}

export interface NoteExcerptOptions {
  reads: ExcerptPreparationReads;
  notePath: string;
  settings: Readonly<Settings>;
  previousNote?: TFile;
  outcomes?: ExcerptOutcomeScope;
}

export interface CardExcerptOptions {
  annotation: AnnotationRecord;
  request: ExcerptRequest | null;
  settings: Readonly<Settings>;
  notePath: string;
  sourceLink: string;
  valid: Effect.Effect<boolean>;
}

export interface PreparedCardExcerpt {
  helper: TemplateLink | null;
  summary(): ExcerptSummary;
}

export class ExcerptPreparation extends Context.Service<
  ExcerptPreparation,
  {
    forNote(options: NoteExcerptOptions): Effect.Effect<PreparedExcerpts>;
    forCard(options: CardExcerptOptions): Effect.Effect<PreparedCardExcerpt>;
  }
>()("zotlit/excerpt-image/ExcerptPreparation") {}
