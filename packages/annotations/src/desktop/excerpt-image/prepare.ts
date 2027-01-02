import type {
  ExcerptMarkdownLink,
  ExcerptSource,
  MaterializedExcerpt,
  NoteExcerpt,
} from "#obsidian/excerpt-image/note-excerpts.ts";
import type {
  CardExcerptOptions,
  NoteExcerptOptions,
  PreparedExcerpts,
} from "#obsidian/excerpt-image/preparation.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/service.ts";
import { Effect, FileSystem, Layer } from "effect";
import { basename, dirname } from "node:path";

import type { Annotation } from "@zotlit/db";
import { attachmentAbsPath, resolveAnnotCachePath } from "@zotlit/db/path";
import type { AttachmentPathContext } from "@zotlit/db/path";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {} from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroFileDownload } from "@zotlit/plugin-services/desktop/zotero-files/download.ts";
import type {
  ObtainedZoteroFile,
  WantedZoteroFile,
} from "@zotlit/plugin-services/desktop/zotero-files/obtain.ts";
import { obtainZoteroFiles } from "@zotlit/plugin-services/desktop/zotero-files/obtain.ts";
import { fileUrlLink } from "@zotlit/plugin-services/obsidian/attachment-import/markdown-link.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";
import {
  UNRECORDED_ZOTERO_FILE,
  zoteroFileRecords,
} from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";

import type { MaterializeOptions, PublicationGate } from "./materialize.ts";
import {
  excerptAssetIdentities,
  makePublicationGate,
  materializeExcerpt,
} from "./materialize.ts";
import { replaceExcerpts } from "./replace.ts";

import {
  excerptAssetIdentityOf,
  isOwnedExcerptAssetPath,
} from "#obsidian/excerpt-image/contract.ts";
import {
  cardExcerpt,
  cardExcerptWithoutFiles,
  excerptMarkdownLink,
  excerptSources,
  excerptWithoutFiles,
  noteExcerpts,
  refusedExcerpt,
  settleExcerpt,
} from "#obsidian/excerpt-image/note-excerpts.ts";
import { ExcerptPreparation } from "#obsidian/excerpt-image/preparation.ts";
import { previousExcerpts } from "#obsidian/excerpt-image/references.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import { ReaderConnection } from "#obsidian/reader-connection/service.ts";

const logged = withLogCategory("excerpt-prepare");

const refuseLogged = (message: string, annotationKey: string) =>
  recover(
    (cause) =>
      Effect.logDebug(message).pipe(
        Effect.annotateLogs({ annotationKey, cause }),
        logged,
      ),
    Effect.succeed(refusedExcerpt("not-drawn")),
  );

const isPresent = (path: string | null) =>
  path === null
    ? Effect.succeed(false)
    : FileSystem.FileSystem.use((fs) => fs.exists(path)).pipe(
        Effect.orElseSucceed(() => false),
      );

const linkExcerpt = Effect.fnUntraced(function* (pngPath: string | null) {
  if (pngPath === null || !(yield* isPresent(pngPath)))
    return refusedExcerpt("no-zotero-image");
  const linked: MaterializedExcerpt = {
    kind: "linked",
    link: fileUrlLink(pngPath, basename(pngPath)),
  };
  return linked;
});

const ONLY_DRAWN = { zoteroPngPath: null };

const withFile = (
  request: Omit<ExcerptRequest, "pdfPath" | "zoteroPngPath">,
  { path, syncedMd5 }: ObtainedZoteroFile,
): ExcerptRequest => ({
  ...request,
  pdfPath: path,
  syncedPdfMd5: syncedMd5 ?? null,
  ...ONLY_DRAWN,
});

const drawExcerpt = Effect.fnUntraced(function* <E>({
  file: { problem, syncedMd5 },
  ...options
}: Omit<MaterializeOptions<E>, "problem"> & { file: ObtainedZoteroFile }) {
  if (problem && syncedMd5 === undefined)
    return { kind: "refused", problem } satisfies MaterializedExcerpt;
  return yield* materializeExcerpt({ ...options, problem });
});

type FileNames = Map<string, string>;

const obtainFiles = Effect.fnUntraced(function* (
  files: ReadonlyMap<string, WantedZoteroFile>,
  {
    namesAfterDownload,
    preview,
  }: { namesAfterDownload: FileNames; preview?: boolean | undefined },
) {
  const obtained = yield* obtainZoteroFiles(files, { preview });
  for (const [key, { path }] of obtained)
    if (path !== null && path !== files.get(key)!.path)
      namesAfterDownload.set(key, basename(path));
  return obtained;
});

export type ExcerptPreparationServices =
  | DeviceStorage
  | ExcerptImageService
  | FileManager
  | FileSystem.FileSystem
  | MetadataCache
  | ReaderConnection
  | Vault
  | VaultDisk
  | Workspace
  | ZoteroFileDownload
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
        Effect.sync(() => {
          const namesAfterDownload: FileNames = new Map();
          return {
            ...cardExcerpt(markdownLinkFrom(options.notePath), {
              annotation: options.annotation,
              materialize: materializeCard(
                { gate, namesAfterDownload },
                options,
              ).pipe(Effect.provideContext(context)),
            }),
            fileNameAfterDownload: (key) => namesAfterDownload.get(key),
          };
        }),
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
  options: NoteExcerptOptions,
  provide: <A, E>(
    effect: Effect.Effect<A, E, ExcerptPreparationServices>,
  ) => Effect.Effect<A, E>,
): PreparedExcerpts {
  const { reads, settings, outcomes } = options;
  const newPathByOldPath = new Map<string, string>();
  const namesAfterDownload: FileNames = new Map();
  const prepareImages = Effect.fnUntraced(function* (
    candidates: readonly NoteExcerpt[],
  ) {
    const [database, libraries, sources] = yield* Effect.all(
      [
        reads.DatabaseIdentity({}),
        reads.Libraries({}),
        excerptSources(reads, candidates),
      ],
      { concurrency: "unbounded" },
    );
    const { dataDir } = deps.paths;
    const copies = settings["attachment.zotero-images"] === "copy";
    const attachments = new Map(
      dataDir !== null && copies
        ? Array.from(sources.values(), ({ attachment }) => [
            attachment.indexedKey,
            attachment,
          ])
        : [],
    );
    const records = yield* zoteroFileRecords(reads, [...attachments.keys()]);
    const files = yield* obtainFiles(
      new Map(
        Array.from(attachments, ([key, attachment]) => [
          key,
          {
            record: records.get(key) ?? UNRECORDED_ZOTERO_FILE,
            path: attachmentAbsPath(attachment, deps.paths),
            mayDownload: true,
          },
        ]),
      ),
      { namesAfterDownload, preview: options.preview },
    );
    const images = yield* ExcerptImageService;
    const operation = yield* images.operation({ outcomes });
    const previous = yield* previousExcerpts(options.previousNote);
    const reader = yield* (yield* ReaderConnection).current;
    const place = { ...options, previous };
    const give = Effect.fnUntraced(function* (
      a: Annotation,
      { attachment, ...inputs }: ExcerptSource,
    ) {
      if (dataDir === null) return yield* excerptWithoutFiles(inputs, place);
      if (!copies)
        return yield* linkExcerpt(
          resolveAnnotCachePath(a, { dataDir, groupID: a.groupID }),
        );
      const file = files.get(attachment.indexedKey)!;
      const request = withFile(
        {
          ...inputs,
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
        },
        file,
      );
      const result = yield* drawExcerpt({
        ...place,
        gate: deps.gate,
        request,
        file,
        resolve: operation.resolve(request),
        preview: options.preview
          ? { readerConnected: reader.status === "connected" }
          : undefined,
      });
      if (result.kind === "saved" || result.kind === "reused") {
        const { path } = result;
        const identities = excerptAssetIdentities(request);
        for (const previousPath of previous.paths)
          if (
            isOwnedExcerptAssetPath(previousPath, identities) &&
            excerptAssetIdentityOf(previousPath) !==
              excerptAssetIdentityOf(path) &&
            dirname(previousPath) === dirname(path)
          )
            newPathByOldPath.set(previousPath, path);
      }
      return result;
    });
    for (const candidate of candidates) {
      const key = candidate.annotation.indexedKey;
      const source = sources.get(key);
      const result = source
        ? yield* give(candidate.annotation, source).pipe(
            refuseLogged("Excerpt preparation failed", key),
          )
        : refusedExcerpt("missing");
      settleExcerpt(candidate, result, previous);
    }
  }, Effect.scoped);
  return {
    ...noteExcerpts(deps.markdownLink, options, (images) =>
      provide(prepareImages(images)),
    ),
    fileNameAfterDownload: (key) => namesAfterDownload.get(key),
    replaceOldImages: Effect.suspend(() =>
      newPathByOldPath.size > 0
        ? provide(replaceExcerpts(newPathByOldPath))
        : Effect.void,
    ).pipe(
      recover(
        (cause) =>
          Effect.logWarning("Older excerpt images stay in the vault").pipe(
            Effect.annotateLogs({ cause }),
            logged,
          ),
        Effect.void,
      ),
    ),
  };
}

const materializeCard = Effect.fnUntraced(function* (
  deps: { gate: PublicationGate; namesAfterDownload: FileNames },
  options: CardExcerptOptions,
) {
  const { request, settings } = options;
  if (!request) return yield* cardExcerptWithoutFiles(options);
  if (settings["attachment.zotero-images"] === "link")
    return yield* linkExcerpt(request.zoteroPngPath);
  const { attachmentKey, pdfPath } = request;
  const files = yield* obtainFiles(
    new Map([
      [
        attachmentKey,
        { record: options.record, path: pdfPath, mayDownload: true },
      ],
    ]),
    { namesAfterDownload: deps.namesAfterDownload },
  );
  const file = files.get(attachmentKey)!;
  const drawn = withFile(request, file);
  const images = yield* ExcerptImageService;
  return yield* drawExcerpt({
    ...options,
    gate: deps.gate,
    file,
    request: drawn,
    resolve: images.resolve(drawn),
  }).pipe(
    refuseLogged("Captured excerpt preparation failed", options.annotation.key),
  );
});
