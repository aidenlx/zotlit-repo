import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";
import type { ExcerptInputs } from "#obsidian/excerpt-image/contract.ts";
import type {
  CardExcerptOptions,
  ExcerptPrepareError,
  NoteExcerptOptions,
  PreparedCardExcerpt,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import type { ReferencedExcerpts } from "#obsidian/excerpt-image/references.ts";
import type { ExcerptPlace } from "#obsidian/excerpt-image/vault-image.ts";
import { Effect, Layer } from "effect";

import type { Annotation, Attachment, TemplateLink } from "@zotlit/db";
import {
  annotationHasCacheImage,
  parseAnnotationPosition,
} from "@zotlit/db/domain";
import { markInertPlaceholder } from "@zotlit/db/template-data";
import { markdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type {} from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import {
  uncheckedImagesMessage,
  ZoteroFilesRefused,
} from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import type {
  ZoteroDownloadCancelled,
  ZoteroFileProblem,
  ZoteroFileRefusal,
  ZoteroImageSubject,
} from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import {
  syntheticFile,
  vaultPathLinker,
} from "@zotlit/plugin-services/obsidian/attachment-import/markdown-link.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";
import { previousExcerpts } from "#obsidian/excerpt-image/references.ts";
import {
  annotationRecordOf,
  syncedPdfMd5Of,
} from "#obsidian/excerpt-image/request.ts";
import { vaultExcerpt } from "#obsidian/excerpt-image/vault-image.ts";

export type MaterializedExcerpt =
  | { kind: "saved"; path: string }
  | { kind: "reused"; path: string }
  | { kind: "planned"; path: string }
  | { kind: "kept"; linkpath: string }
  | { kind: "linked"; link: TemplateLink }
  | {
      kind: "refused";
      problem: ZoteroFileProblem;
      path?: string;
    };

export const refusedExcerpt = (
  reason: Exclude<ZoteroFileProblem["reason"], "folder-not-approved">,
): MaterializedExcerpt => ({ kind: "refused", problem: { reason } });

type ExcerptLinkTarget = { path: string } | { linkpath: string };

export type ExcerptMarkdownLink = (
  target: ExcerptLinkTarget,
  subpath?: string,
  alias?: string,
) => string;

interface PreparedExcerpt {
  subject: ZoteroImageSubject;
  result: MaterializedExcerpt;
  previousLink?: { linkpath: string };
  used: boolean;
  prepared: boolean;
}

export interface NoteExcerpt extends PreparedExcerpt {
  annotation: Annotation;
  helper: TemplateLink;
}

const DRAFT: MaterializedExcerpt = {
  kind: "kept",
  linkpath: "zotlit-excerpt-draft",
};

const isDraft = ({ used, prepared }: PreparedExcerpt) => used && !prepared;

/** From here, Obsidian writes a path unchanged in each of its link formats. */
const VAULT_ROOT = "";

export const excerptMarkdownLink = Effect.zipWith(
  markdownLinker,
  vaultPathLinker,
  (link, linkToPath) =>
    (notePath: string): ExcerptMarkdownLink =>
    (target, subpath, alias) =>
      "linkpath" in target
        ? link(syntheticFile(target.linkpath), VAULT_ROOT, { subpath, alias })
        : linkToPath(target.path, notePath, { subpath, alias }),
);

const subjectOf = (
  key: string,
  { pageLabel }: Pick<Annotation, "pageLabel">,
): ZoteroImageSubject => ({ kind: "annotation", key, pageLabel });

export function noteExcerpts(
  markdownLink: ExcerptMarkdownLink,
  { preview = false }: Pick<NoteExcerptOptions, "preview">,
  prepareImages: (
    images: readonly NoteExcerpt[],
  ) => Effect.Effect<void, ExcerptPrepareError>,
): PreparedExcerpts {
  const candidates = new Map<string, NoteExcerpt>();
  const drafts = () => [...candidates.values()].filter(isDraft);
  return {
    hasDraft: () => drafts().length > 0,
    prepare: Effect.gen(function* () {
      const images = preview ? [...candidates.values()] : drafts();
      yield* prepareImages(images);
      for (const image of images) image.prepared = true;
    }),
    annotationImageLink(annotation) {
      if (!annotationHasCacheImage(annotation.type)) return null;
      const prior = candidates.get(annotation.indexedKey);
      if (prior) return prior.helper;
      const excerpt: NoteExcerpt = {
        annotation,
        subject: subjectOf(annotation.indexedKey, annotation),
        result: DRAFT,
        used: false,
        prepared: false,
        helper: () => "",
      };
      excerpt.helper = createExcerptLink(markdownLink, excerpt);
      candidates.set(annotation.indexedKey, excerpt);
      return excerpt.helper;
    },
    refusals: () => refusedExcerpts(candidates.values()),
    plannedImages: () =>
      candidates
        .values()
        .filter(({ used, result }) => used && result.kind === "planned")
        .map(({ subject }) => subject)
        .toArray(),
    fileNameAfterDownload: () => undefined,
    replaceOldImages: Effect.void,
  };
}

export function cardExcerpt(
  markdownLink: ExcerptMarkdownLink,
  options: {
    annotation: AnnotationRecord;
    materialize: Effect.Effect<MaterializedExcerpt, ZoteroDownloadCancelled>;
  },
): PreparedCardExcerpt {
  const { annotation, materialize } = options;
  const state: PreparedExcerpt = {
    subject: subjectOf(annotation.key, annotation),
    result: DRAFT,
    used: false,
    prepared: false,
  };
  return {
    helper: annotationHasCacheImage(annotation.type)
      ? createExcerptLink(markdownLink, state)
      : null,
    hasDraft: () => isDraft(state),
    prepare: Effect.map(materialize, (result) => {
      state.result = result;
      state.prepared = true;
    }),
    refusals: () => refusedExcerpts([state]),
    fileNameAfterDownload: () => undefined,
  };
}

export interface ExcerptSource extends ExcerptInputs {
  readonly attachment: Attachment;
}

export const excerptSources = Effect.fnUntraced(function* (
  reads: Pick<ZoteroReadsApi, "AttachmentFile" | "AttachmentsByKeys">,
  candidates: readonly NoteExcerpt[],
) {
  const keysByLibrary = Map.groupBy(
    candidates,
    ({ annotation }) => annotation.libraryID,
  );
  const attachments = yield* Effect.forEach(
    keysByLibrary,
    ([libraryID, group]) =>
      reads.AttachmentsByKeys({
        libraryID,
        keys: group.map(({ annotation }) => annotation.parentKey),
      }),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((lists) => lists.flat()));
  const files = yield* Effect.forEach(
    attachments,
    (attachment) =>
      Effect.map(
        syncedPdfMd5Of(reads, attachment.indexedKey),
        (syncedPdfMd5) =>
          [attachment.itemID, { attachment, syncedPdfMd5 }] as const,
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries) => new Map(entries)));
  return new Map(
    candidates.flatMap(({ annotation }) => {
      const file = files.get(annotation.parentItemID);
      if (!file) return [];
      const { attachment, syncedPdfMd5 } = file;
      const source: ExcerptSource = {
        attachment,
        attachmentKey: attachment.indexedKey,
        syncedPdfMd5,
        annotation: annotationRecordOf(
          annotation,
          attachment,
          parseAnnotationPosition(
            annotation.position,
            attachment.contentType ?? "application/pdf",
          ),
        ),
      };
      return [[annotation.indexedKey, source] as const];
    }),
  );
});

export const excerptWithoutFiles = (
  inputs: ExcerptInputs,
  place: ExcerptPlace,
): Effect.Effect<MaterializedExcerpt, never, Vault> =>
  place.settings["attachment.zotero-images"] === "copy"
    ? Effect.map(
        vaultExcerpt(inputs, place),
        ({ existing, kept, plannedPath }) =>
          existing ??
          kept ?? {
            kind: "refused",
            problem: { reason: "no-local-files" },
            path: plannedPath,
          },
      )
    : Effect.succeed(refusedExcerpt("no-local-files"));

export const cardExcerptWithoutFiles = (options: CardExcerptOptions) =>
  excerptWithoutFiles(
    { ...options, attachmentKey: options.annotation.parentKey },
    options,
  );

export function settleExcerpt(
  candidate: NoteExcerpt,
  result: MaterializedExcerpt,
  previous: ReferencedExcerpts,
) {
  candidate.result = result;
  const linkpath =
    "path" in result && result.path !== undefined
      ? previous.linkpathByPath.get(result.path)
      : undefined;
  if (linkpath) candidate.previousLink = { linkpath };
  if (result.kind === "planned")
    markInertPlaceholder(
      candidate.helper,
      uncheckedImagesMessage([candidate.subject]),
    );
  if (result.kind === "refused") {
    const { subject } = candidate;
    const { problem } = result;
    markInertPlaceholder(
      candidate.helper,
      ZoteroFilesRefused.make({ refusals: [{ subject, problem }] }).message,
    );
  }
}

export const layerExcerptsWithoutFiles = Layer.effect(
  ExcerptPreparation,
  Effect.gen(function* () {
    const markdownLinkFrom = yield* excerptMarkdownLink;
    const context = yield* Effect.context<MetadataCache | Vault | Workspace>();
    return ExcerptPreparation.of({
      forNote: Effect.fn("ExcerptPreparation.forNote")((options) =>
        Effect.sync(() =>
          noteExcerpts(
            markdownLinkFrom(options.notePath),
            options,
            Effect.fnUntraced(function* (images) {
              const previous = yield* previousExcerpts(options.previousNote);
              const sources = yield* excerptSources(options.reads, images);
              for (const image of images) {
                const source = sources.get(image.annotation.indexedKey);
                const result = source
                  ? yield* excerptWithoutFiles(source, { ...options, previous })
                  : refusedExcerpt("missing");
                settleExcerpt(image, result, previous);
              }
            }, Effect.provideContext(context)),
          ),
        ),
      ),
      forCard: Effect.fn("ExcerptPreparation.forCard")((options) =>
        Effect.sync(() =>
          cardExcerpt(markdownLinkFrom(options.notePath), {
            annotation: options.annotation,
            materialize: cardExcerptWithoutFiles(options).pipe(
              Effect.provideContext(context),
            ),
          }),
        ),
      ),
    });
  }),
);

function linkTarget(
  result: Exclude<MaterializedExcerpt, { kind: "linked" }>,
): ExcerptLinkTarget | undefined {
  if (result.kind === "kept") return result;
  return result.path === undefined ? undefined : { path: result.path };
}

function createExcerptLink(
  markdownLink: ExcerptMarkdownLink,
  state: PreparedExcerpt,
): TemplateLink {
  return (alias, subpath) => {
    state.used = true;
    const result = state.prepared ? state.result : DRAFT;
    if (result.kind === "linked") return result.link(alias, subpath);
    const target = state.previousLink ?? linkTarget(result);
    return target ? markdownLink(target, subpath, alias) : "";
  };
}

function refusedExcerpts(
  states: Iterable<PreparedExcerpt>,
): ZoteroFileRefusal[] {
  return Iterator.from(states)
    .flatMap(({ used, prepared, subject, result }) =>
      used && prepared && result.kind === "refused"
        ? [{ subject, problem: result.problem }]
        : [],
    )
    .toArray();
}
