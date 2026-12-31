import type {
  ExcerptMarkdownLink,
  MaterializedExcerpt,
  NoteExcerpt,
} from "#obsidian/excerpt-image/note-excerpts.ts";
import type {
  CardExcerptOptions,
  NoteExcerptOptions,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/service.ts";
import type { FileSystem } from "effect";
import { Effect, Layer } from "effect";
import { dirname } from "node:path";

import {
  annotationHasCacheImage,
  parseAnnotationPosition,
} from "@zotlit/db/domain";
import { attachmentAbsPath, resolveAnnotCachePath } from "@zotlit/db/path";
import type { AttachmentPathContext } from "@zotlit/db/path";
import type { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {} from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";

import type { PublicationGate } from "./materialize.ts";
import {
  excerptAssetIdentities,
  makePublicationGate,
  materializeExcerpt,
  retainExcerpt,
} from "./materialize.ts";
import { replaceExcerpts } from "./replace.ts";

import {
  excerptAssetIdentity,
  excerptAssetIdentityOf,
  isOwnedExcerptAssetPath,
} from "#obsidian/excerpt-image/contract.ts";
import {
  cardExcerpt,
  excerptMarkdownLink,
  noteExcerpts,
} from "#obsidian/excerpt-image/note-excerpts.ts";
import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";
import {
  NO_REFERENCED_EXCERPTS,
  referencedExcerpts,
} from "#obsidian/excerpt-image/references.ts";
import {
  annotationRecordOf,
  syncedPdfMd5Of,
} from "#obsidian/excerpt-image/request.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";

const logged = withLogCategory("excerpt-prepare");

const skipLogged = (message: string, annotationKey: string) =>
  recover(
    (cause) =>
      Effect.logDebug(message).pipe(
        Effect.annotateLogs({ annotationKey, cause }),
        logged,
      ),
    Effect.void,
  );

export type ExcerptPreparationServices =
  | ExcerptImageService
  | FileManager
  | FileSystem.FileSystem
  | MetadataCache
  | Vault
  | VaultDisk
  | Workspace
  | ZoteroPref;

export const layerExcerptPreparation = Layer.effect(
  ExcerptPreparation,
  Effect.gen(function* () {
    const context = yield* Effect.context<ExcerptPreparationServices>();
    const gate = yield* makePublicationGate;
    const markdownLinkFrom = yield* excerptMarkdownLink;
    return ExcerptPreparation.of({
      forNote: Effect.fn("ExcerptPreparation.forNote")(function* (options) {
        return imagesOfNote(
          {
            gate,
            markdownLink: markdownLinkFrom(options.notePath),
            paths: yield* libraryFilePaths,
          },
          options,
          (effect) => Effect.provideContext(effect, context),
        );
      }, Effect.provideContext(context)),
      forCard: Effect.fn("ExcerptPreparation.forCard")((options) =>
        Effect.sync(() =>
          cardExcerpt(markdownLinkFrom(options.notePath), {
            materialize: materializeCard(gate, options).pipe(
              Effect.provideContext(context),
            ),
            sourceLink: options.sourceLink,
            image: annotationHasCacheImage(options.annotation.type),
          }),
        ),
      ),
    });
  }),
);

function imagesOfNote(
  deps: {
    gate: PublicationGate;
    markdownLink: ExcerptMarkdownLink;
    paths: AttachmentPathContext;
  },
  { reads, notePath, settings, previousNote, outcomes }: NoteExcerptOptions,
  provide: <A, E>(
    effect: Effect.Effect<A, E, ExcerptPreparationServices>,
  ) => Effect.Effect<A, E>,
): PreparedExcerpts {
  const prepareImages = Effect.fnUntraced(function* (
    candidates: readonly NoteExcerpt[],
  ) {
    const keysByLibrary = Map.groupBy(
      candidates,
      ({ annotation }) => annotation.libraryID,
    );
    const [database, libraries, attachmentLists] = yield* Effect.all(
      [
        reads.DatabaseIdentity({}),
        reads.Libraries({}),
        Effect.forEach(
          keysByLibrary,
          ([libraryID, group]) =>
            reads.AttachmentsByKeys({
              libraryID,
              keys: group.map(({ annotation }) => annotation.parentKey),
            }),
          { concurrency: "unbounded" },
        ),
      ],
      { concurrency: "unbounded" },
    );
    const attachments = new Map(
      attachmentLists.flat().map((a) => [a.itemID, a]),
    );
    const syncedPdfMd5s = yield* Effect.forEach(
      attachments.values(),
      ({ itemID, indexedKey }) =>
        Effect.map(
          syncedPdfMd5Of(reads, indexedKey),
          (md5) => [itemID, md5] as const,
        ),
      { concurrency: "unbounded" },
    ).pipe(Effect.map((entries) => new Map(entries)));
    const images = yield* ExcerptImageService;
    const operation = yield* images.operation({ outcomes });
    const previous = previousNote
      ? yield* referencedExcerpts(previousNote)
      : NO_REFERENCED_EXCERPTS;
    const newPathByOldPath = new Map<string, string>();
    const dataDir = deps.paths.dataDir;
    if (dataDir === null)
      yield* Effect.logDebug(
        "No new excerpt images: the online library has no files on this computer",
      );
    for (const candidate of candidates) {
      const a = candidate.annotation;
      yield* Effect.gen(function* () {
        const attachment = attachments.get(a.parentItemID);
        if (!attachment) return;
        const retain = (
          identities: readonly string[],
          zoteroPngPath: string | null,
        ) =>
          retainExcerpt({
            annotationKey: a.indexedKey,
            identities,
            zoteroPngPath,
            previous,
          });
        if (dataDir === null) {
          const image = yield* retain(
            [excerptAssetIdentity(attachment.indexedKey, a.indexedKey)],
            null,
          );
          const linkpath = image && previous.linkpathByPath.get(image.path);
          if (linkpath) candidate.result = { kind: "kept", linkpath };
          return;
        }
        const position = parseAnnotationPosition(
          a.position,
          attachment.contentType ?? "application/pdf",
        );
        const request: ExcerptRequest = {
          annotation: annotationRecordOf(a, attachment, position),
          source: {
            kind: "zotero-db",
            database,
            libraryID: a.libraryID,
            libraryRevision:
              libraries.find((l) => l.libraryID === a.libraryID)
                ?.clientVersion ?? null,
          },
          sourceScope: dataDir,
          libraryID: a.libraryID,
          attachmentKey: attachment.indexedKey,
          pdfPath: attachmentAbsPath(attachment, deps.paths),
          syncedPdfMd5: syncedPdfMd5s.get(attachment.itemID) ?? null,
          zoteroPngPath: resolveAnnotCachePath(a, {
            dataDir,
            groupID: a.groupID,
          }),
        };
        yield* Effect.gen(function* () {
          candidate.result = yield* materializeExcerpt({
            gate: deps.gate,
            notePath,
            settings,
            request,
            resolve: operation.resolve(request),
          });
        }).pipe(skipLogged("Excerpt resolution failed", a.indexedKey));
        const identities = excerptAssetIdentities(request);
        if (candidate.result.kind === "unavailable")
          candidate.result =
            (yield* retain(identities, request.zoteroPngPath)) ??
            candidate.result;
        if (!("path" in candidate.result)) return;
        const { path } = candidate.result;
        const linkpath = previous.linkpathByPath.get(path);
        if (linkpath) candidate.previousLink = { linkpath };
        if (candidate.result.kind === "retained") return;
        for (const previousPath of previous.paths)
          if (
            isOwnedExcerptAssetPath(previousPath, identities) &&
            excerptAssetIdentityOf(previousPath) !==
              excerptAssetIdentityOf(path) &&
            dirname(previousPath) === dirname(path)
          )
            newPathByOldPath.set(previousPath, path);
      }).pipe(skipLogged("Excerpt preparation failed", a.indexedKey));
    }
    if (newPathByOldPath.size > 0)
      yield* replaceExcerpts(newPathByOldPath).pipe(
        recover(
          (cause) =>
            Effect.logWarning("Older excerpt images stay in the vault").pipe(
              Effect.annotateLogs({ cause }),
              logged,
            ),
          Effect.void,
        ),
      );
  }, Effect.scoped);
  return noteExcerpts(deps.markdownLink, (images) =>
    provide(prepareImages(images)),
  );
}

const materializeCard = Effect.fnUntraced(function* (
  gate: PublicationGate,
  { annotation, request, settings, notePath, valid }: CardExcerptOptions,
) {
  let result: MaterializedExcerpt = {
    kind: "unavailable",
    reason: settings["attachment.import"] ? "source" : "disabled",
  };
  if (request && settings["attachment.import"] && (yield* valid)) {
    const images = yield* ExcerptImageService;
    yield* Effect.gen(function* () {
      result = yield* materializeExcerpt({
        gate,
        notePath,
        settings,
        request,
        resolve: images.resolve(request),
        valid,
      });
    }).pipe(skipLogged("Captured excerpt preparation failed", annotation.key));
  }
  return result;
});
