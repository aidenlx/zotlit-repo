import type {
  CardExcerptOptions,
  NoteExcerptOptions,
  PreparedCardExcerpt,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/service.ts";
import type { FileSystem } from "effect";
import { Effect, Layer } from "effect";
import { dirname } from "node:path";
import type { TFile } from "obsidian";

import type { Annotation, TemplateLink } from "@zotlit/db";
import {
  annotationHasCacheImage,
  parseAnnotationPosition,
} from "@zotlit/db/domain";
import { attachmentAbsPath, resolveAnnotCachePath } from "@zotlit/db/path";
import type { AttachmentPathContext } from "@zotlit/db/path";
import { markdownLinker } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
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
import { annotationOpenUri } from "@zotlit/zotero-types/uri";

import { createExcerptLink, summarizeExcerpts } from "./helper.ts";
import { excerptAssetIdentity } from "./key.ts";
import type { MaterializedExcerpt, PublicationGate } from "./materialize.ts";
import {
  excerptAssetIdentities,
  isOwnedExcerptAssetPath,
  makePublicationGate,
  materializeExcerpt,
  retainExcerpt,
} from "./materialize.ts";
import { replaceExcerpts } from "./replace.ts";

import { excerptAssetIdentityOf } from "#obsidian/excerpt-image/contract.ts";
import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";
import {
  NO_REFERENCED_EXCERPTS,
  referencedExcerpts,
} from "#obsidian/excerpt-image/references.ts";
import { annotationRecordOf } from "#obsidian/excerpt-image/request.ts";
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
    const link = yield* markdownLinker;
    const markdownLinkFrom =
      (notePath: string) => (file: TFile, subpath?: string, alias?: string) =>
        link(file, notePath, { subpath, alias });
    return ExcerptPreparation.of({
      forNote: Effect.fn("ExcerptPreparation.forNote")(function* (options) {
        return noteExcerpts(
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
        cardExcerpt(gate, markdownLinkFrom(options.notePath), options).pipe(
          Effect.provideContext(context),
        ),
      ),
    });
  }),
);

interface Candidate {
  annotation: Annotation;
  result: MaterializedExcerpt;
  sourceLink: string;
  used: boolean;
  helper: TemplateLink;
}

function noteExcerpts(
  deps: {
    gate: PublicationGate;
    markdownLink: Parameters<typeof createExcerptLink>[0];
    paths: AttachmentPathContext;
  },
  { reads, notePath, settings, previousNote, outcomes }: NoteExcerptOptions,
  provide: <A, E>(
    effect: Effect.Effect<A, E, ExcerptPreparationServices>,
  ) => Effect.Effect<A, E>,
): PreparedExcerpts {
  const candidates = new Map<string, Candidate>();
  const prepare = Effect.gen(function* () {
    const keysByLibrary = Map.groupBy(
      candidates.values(),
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
    for (const candidate of candidates.values()) {
      const a = candidate.annotation;
      yield* Effect.gen(function* () {
        const attachment = attachments.get(a.parentItemID);
        if (!attachment) return;
        const retain = Effect.fnUntraced(function* (
          identities: readonly string[],
          zoteroPngPath: string | null,
        ) {
          candidate.result =
            (yield* retainExcerpt({
              annotationKey: a.indexedKey,
              identities,
              zoteroPngPath,
              previous,
            })) ?? candidate.result;
        });
        if (dataDir === null) {
          yield* retain(
            [excerptAssetIdentity(attachment.indexedKey, a.indexedKey)],
            null,
          );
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
          zoteroPngPath: resolveAnnotCachePath(a, {
            dataDir,
            groupID: a.groupID,
          }),
        };
        yield* Effect.gen(function* () {
          if (!settings["attachment.import"]) {
            candidate.result = { kind: "unavailable", reason: "disabled" };
            return;
          }
          const outcome = yield* operation.resolve(request);
          candidate.result = yield* materializeExcerpt({
            gate: deps.gate,
            notePath,
            settings,
            request,
            outcome,
          });
        }).pipe(skipLogged("Excerpt resolution failed", a.indexedKey));
        const identities = excerptAssetIdentities(request);
        if (candidate.result.kind === "unavailable")
          yield* retain(identities, request.zoteroPngPath);
        if (candidate.result.kind !== "saved") return;
        const { path } = candidate.result;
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
  }).pipe(Effect.scoped, provide);
  return {
    annotationImageLink(annotation) {
      if (!annotationHasCacheImage(annotation.type)) return null;
      const prior = candidates.get(annotation.indexedKey);
      if (prior) return prior.helper;
      const candidate: Candidate = {
        annotation,
        result: { kind: "unavailable", reason: "source" },
        sourceLink: `[Zotero](${annotationOpenUri({ attachmentKey: annotation.parentKey, annotationKey: annotation.key, groupID: annotation.groupID, pageLabel: annotation.pageLabel })})`,
        used: false,
        helper: () => "",
      };
      candidate.helper = createExcerptLink(deps.markdownLink, candidate);
      candidates.set(annotation.indexedKey, candidate);
      return candidate.helper;
    },
    prepare,
    summary() {
      return summarizeExcerpts(candidates.values());
    },
  };
}

const cardExcerpt = Effect.fnUntraced(function* (
  gate: PublicationGate,
  markdownLink: Parameters<typeof createExcerptLink>[0],
  options: CardExcerptOptions,
) {
  const { annotation, request, settings } = options;
  let result: MaterializedExcerpt = {
    kind: "unavailable",
    reason: settings["attachment.import"] ? "source" : "disabled",
  };
  const image = annotationHasCacheImage(annotation.type);
  if (
    image &&
    request &&
    settings["attachment.import"] &&
    (yield* options.valid)
  ) {
    const images = yield* ExcerptImageService;
    yield* Effect.gen(function* () {
      const outcome = yield* images.resolve(request);
      if (yield* options.valid)
        result = yield* materializeExcerpt({
          gate,
          notePath: options.notePath,
          settings,
          request,
          outcome,
          valid: options.valid,
        });
    }).pipe(skipLogged("Captured excerpt preparation failed", annotation.key));
  }
  const state = { used: false, result, sourceLink: options.sourceLink };
  const prepared: PreparedCardExcerpt = {
    helper: image ? createExcerptLink(markdownLink, state) : null,
    summary() {
      return summarizeExcerpts([state]);
    },
  };
  return prepared;
});
