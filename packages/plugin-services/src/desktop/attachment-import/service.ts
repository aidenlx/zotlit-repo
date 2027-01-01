import type {} from "#core/attachment-import/settings.ts";
import type {
  ZoteroFileProblem,
  ZoteroFileRefusal,
  ZoteroFileSubject,
} from "#core/zotero-files/refusal.ts";
import type {
  ObtainedZoteroFile,
  WantedZoteroFile,
} from "#desktop/zotero-files/obtain.ts";
import type {
  AttachmentImportBatch,
  CanonicalRoots,
  NoteImageSource,
  SourceOrigin,
} from "#obsidian/attachment-import/tag.ts";
import {
  Effect,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Stream,
  SubscriptionRef,
} from "effect";
import {
  dirname as sourceDirname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import { dirname as noteDirname } from "node:path/posix";
import { normalizePath } from "obsidian";

import { attachmentFolderPath } from "@zotlit/obsidian-kit/attachment-folder.ts";
import {
  joinFolderPath,
  normalizeFolderPath,
} from "@zotlit/obsidian-kit/ensure-folder.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import type { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { ensureVaultFolder } from "@zotlit/obsidian-kit/vault-folder.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import {
  forkAfterGraph,
  startAfterGraph,
} from "@zotlit/plugin-kernel/graph-built.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import { normalizeFilename } from "@zotlit/templates";

import type { AttachmentCopyItem } from "./copy-attachments.ts";
import { copyAttachment } from "./copy-attachments.ts";
import {
  buildCanonicalRoots,
  canonicalize,
  confirmSource,
  NO_ROOTS,
  trustedRootOnDisk,
} from "./source.ts";

import { refusalOf } from "#core/zotero-files/refusal.ts";
import { resolvedChanged, ZoteroPref } from "#core/zotero-pref/service.ts";
import { NativeAddon } from "#desktop/native-addon/service.ts";
import { ZoteroFileDownload } from "#desktop/zotero-files/download.ts";
import { obtainZoteroFiles } from "#desktop/zotero-files/obtain.ts";
import {
  loadApprovedFolders,
  saveApprovedFolders,
} from "#obsidian/attachment-import/approved-folders.ts";
import {
  fileUrl,
  fileUrlLink,
  vaultPathLinker,
} from "#obsidian/attachment-import/markdown-link.ts";
import {
  AttachmentCopyError,
  AttachmentImport,
} from "#obsidian/attachment-import/tag.ts";
import { libraryFilePaths } from "#obsidian/library-source/paths.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

const logged = withLogCategory("attachment-import");

export type AttachmentImportServices =
  | PluginSettings
  | ZoteroPref
  | FileManager
  | MetadataCache
  | Vault
  | ObsidianEnv
  | VaultDisk
  | DeviceStorage
  | FileSystem.FileSystem
  | NativeAddon
  | ZoteroFileDownload
  | GraphBuilt;

interface CopyTarget {
  readonly vaultPath: string;
  readonly dest: string;
}

export const layerAttachmentImport: Layer.Layer<
  AttachmentImport,
  never,
  AttachmentImportServices
> = Layer.effect(
  AttachmentImport,
  Effect.gen(function* () {
    const settings = yield* PluginSettings;
    const pref = yield* ZoteroPref;
    const vault = yield* Vault;
    const platform = (yield* ObsidianEnv).os;
    const { basePath } = yield* VaultDisk;
    const fs = yield* FileSystem.FileSystem;
    const nativeAddon = yield* NativeAddon;
    const storage = yield* DeviceStorage;
    const save = (folders: readonly string[]) =>
      saveApprovedFolders(folders).pipe(
        Effect.provideService(DeviceStorage, storage),
      );
    const download = yield* ZoteroFileDownload;
    const link = yield* vaultPathLinker;

    const obtain = Effect.fnUntraced(
      function* (
        images: Iterable<NoteImageSource>,
        mayDownload: (source: NoteImageSource) => Effect.Effect<boolean>,
      ) {
        const wanted = new Map<string, WantedZoteroFile>();
        for (const source of images)
          wanted.set(source.subject.key, {
            ...source,
            mayDownload: yield* mayDownload(source),
          });
        return yield* obtainZoteroFiles(wanted);
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ZoteroFileDownload, download),
      Effect.provideService(DeviceStorage, storage),
      Effect.interruptible,
    );

    const load = yield* startAfterGraph(
      loadApprovedFolders.pipe(
        Effect.tapError((error) =>
          Effect.logWarning("The approved folders are unreadable").pipe(
            Effect.annotateLogs({ error: error.message }),
            logged,
          ),
        ),
      ),
    );
    const usableFolders = load.wait.pipe(
      Effect.orElseSucceed((): readonly string[] => []),
    );
    const unlocated = libraryFilePaths.pipe(
      Effect.provideService(ZoteroPref, pref),
      Effect.map(({ dataDir }): ZoteroFileProblem =>
        dataDir === null ? { reason: "no-local-files" } : MISSING,
      ),
    );
    const roots = yield* SubscriptionRef.make<CanonicalRoots>(NO_ROOTS);
    const rebuildRoots = SubscriptionRef.updateEffect(roots, () =>
      Effect.gen(function* () {
        const { dataDir, baseAttachmentPath } = yield* libraryFilePaths.pipe(
          Effect.provideService(ZoteroPref, pref),
        );
        return yield* buildCanonicalRoots(
          {
            dataDir,
            baseAttachmentPath,
            approvedFolders: yield* usableFolders,
          },
          platform,
        );
      }),
    );

    yield* Effect.addFinalizer(() => PubSub.shutdown(roots.pubsub));

    yield* forkAfterGraph(
      forkEach(
        Stream.merge(
          settings.changes.pipe(
            Stream.filter(
              (value) => value["attachment.zotero-images"] === "copy",
            ),
          ),
          resolvedChanged(pref),
        ),
        () => rebuildRoots,
      ).pipe(Effect.andThen(rebuildRoots)),
    );

    const locateSource = Effect.fnUntraced(function* (
      { path, problem }: ObtainedZoteroFile,
      origin: SourceOrigin,
    ) {
      if (path === null) return yield* unlocated;
      const rootsNow = yield* SubscriptionRef.get(roots);
      const root = yield* trustedRootOnDisk(path, origin, rootsNow);
      if (root === undefined) return outsideTrustedRoots(path, origin);
      const found = yield* confirmSource(
        { path, root, origin },
        rootsNow.caseInsensitive,
      );
      if (found.status === "refused") return outsideTrustedRoots(path, origin);
      if (problem) return problem;
      return found.status === "confirmed" ? found.source : MISSING;
    });

    const copyBatch = (
      notePath: string,
      folderPath: string,
    ): AttachmentImportBatch => {
      const images = new Map<NoteImageSource, CopyTarget>();
      const existsInVault = ({ vaultPath }: CopyTarget) =>
        Effect.map(vault.getFileByPath(vaultPath), (file) => file !== null);
      return {
        link: (source) => {
          const path = normalizePath(
            joinFolderPath(folderPath, normalizeFilename(source.vaultName)),
          );
          return (alias, subpath) => {
            images.set(source, {
              vaultPath: path,
              dest: absoluteVaultPath(basePath, path, folderPath),
            });
            return link(path, notePath, {
              ...(subpath === undefined ? {} : { subpath }),
              ...(alias === undefined ? {} : { alias }),
            });
          };
        },
        commit: Effect.fn("AttachmentImport.commit")(
          function* (others = []) {
            const refusals = [...others];
            const copies: (AttachmentCopyItem & {
              subject: ZoteroFileSubject;
            })[] = [];
            const files = yield* obtain(images.keys(), (source) =>
              existsInVault(images.get(source)!).pipe(
                Effect.map((exists) => !exists),
              ),
            );
            for (const [{ subject, origin }, target] of images) {
              const file = files.get(subject.key)!;
              const located = yield* locateSource(file, origin);
              if ("kind" in located)
                copies.push({ subject, source: located, dest: target.dest });
              else if (!(yield* existsInVault(target)))
                refusals.push({ subject, problem: located });
            }
            yield* refuse(refusals);
            if (copies.length === 0) return NO_NEW_URLS;
            yield* ensureVaultFolder(folderPath).pipe(
              Effect.provideService(Vault, vault),
            );
            const clone = yield* nativeAddon.cloneMethod;
            for (const { subject, ...item } of copies) {
              const outcome = yield* copyAttachment(item, clone).pipe(
                Effect.mapError((cause) =>
                  AttachmentCopyError.make({ message: cause.message, cause }),
                ),
              );
              if (outcome === "missing")
                yield* refuse([{ subject, problem: MISSING }]);
            }
            return NO_NEW_URLS;
          },
          Effect.scoped,
          Effect.provideService(FileSystem.FileSystem, fs),
          logged,
        ),
      };
    };

    const linkBatch = (): AttachmentImportBatch => {
      const images = new Set<NoteImageSource>();
      const isPresent = ({ path }: NoteImageSource) =>
        path === null
          ? Effect.succeed(false)
          : fs.exists(path).pipe(Effect.orElseSucceed(() => false));
      return {
        link: (source) => {
          const fileLink =
            source.path === null
              ? () => ""
              : fileUrlLink(source.path, source.vaultName);
          return (alias, subpath) => {
            images.add(source);
            return fileLink(alias, subpath);
          };
        },
        commit: Effect.fn("AttachmentImport.commit")(function* (others = []) {
          const refusals = [...others];
          const absent = yield* Effect.filter(images, (source) =>
            isPresent(source).pipe(Effect.map((present) => !present)),
          );
          const files = yield* obtain(absent, () => Effect.succeed(true));
          const newUrls = new Map<string, string>();
          for (const { subject, path } of absent) {
            const file = files.get(subject.key)!;
            const problem = path === null ? yield* unlocated : file.problem;
            if (problem) refusals.push({ subject, problem });
            else if (path !== null && file.path !== null && file.path !== path)
              newUrls.set(fileUrl(path), fileUrl(file.path));
          }
          yield* refuse(refusals);
          return newUrls;
        }, logged),
      };
    };

    return AttachmentImport.of({
      ...load,
      rootsChanges: SubscriptionRef.changes(roots),
      approveFolder: Effect.fn("AttachmentImport.approveFolder")(
        function* (folder) {
          yield* usableFolders;
          const canonical = yield* canonicalize(folder).pipe(
            Effect.catchTag("PlatformError", (error) =>
              Effect.logWarning(
                "Ignored an approved folder that cannot be read",
              ).pipe(
                Effect.annotateLogs({ reason: error.reason._tag }),
                logged,
                Effect.as(undefined),
              ),
            ),
          );
          if (canonical === undefined) return null;
          if (canonical === null) {
            yield* Effect.logWarning(
              "Ignored an approved folder that does not resolve",
            ).pipe(logged);
            return null;
          }
          yield* load.replace((now) => {
            const folders = now.state === "ready" ? now.value : [];
            if (folders.includes(canonical)) return Effect.succeedNone;
            const granted = [...folders, canonical];
            return save(granted).pipe(Effect.as(Option.some(granted)));
          });
          yield* rebuildRoots;
          return canonical;
        },
      ),
      revokeFolder: Effect.fn("AttachmentImport.revokeFolder")(
        function* (folder) {
          yield* load.wait;
          yield* load.replace((now) => {
            if (now.state !== "ready" || !now.value.includes(folder))
              return Effect.succeedNone;
            const remaining = now.value.filter((path) => path !== folder);
            return save(remaining).pipe(Effect.as(Option.some(remaining)));
          });
          yield* rebuildRoots;
        },
      ),
      prepare: Effect.fn("AttachmentImport.prepare")(
        function* (notePath, prepareOptions) {
          const current = yield* settings.current;
          if (current["attachment.zotero-images"] === "link")
            return linkBatch();
          const cache = prepareOptions?.folderCache;
          const cacheKey = noteDirname(notePath);
          let folderPath = cache?.get(cacheKey);
          if (folderPath === undefined) {
            folderPath = yield* attachmentFolderPath(
              current["attachment.folder-path"],
              notePath,
            ).pipe(
              Effect.provideService(Vault, vault),
              Effect.map((folder) => normalizeFolderPath(folder)),
            );
            cache?.set(cacheKey, folderPath);
          }
          yield* rebuildRoots;
          yield* Effect.logDebug("Prepared attachment import").pipe(
            Effect.annotateLogs({ notePath, folderPath }),
            logged,
          );
          return copyBatch(notePath, folderPath);
        },
      ),
    });
  }),
);

const NO_NEW_URLS: ReadonlyMap<string, string> = new Map();
const MISSING: ZoteroFileProblem = { reason: "missing" };

function refuse(refusals: readonly ZoteroFileRefusal[]) {
  const refused = refusalOf(refusals);
  return refused ? Effect.fail(refused) : Effect.void;
}

const outsideTrustedRoots = (
  path: string,
  origin: SourceOrigin,
): ZoteroFileProblem =>
  origin === "linked-absolute"
    ? { reason: "folder-not-approved", folder: sourceDirname(path) }
    : MISSING;

function absoluteVaultPath(
  basePath: string,
  vaultPath: string,
  folderPath: string,
): string {
  const dest = join(basePath, vaultPath);
  assertContained(join(basePath, folderPath), dest);
  return dest;
}

function assertContained(root: string, dest: string): void {
  const rel = relative(root, dest);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("Attachment destination escaped the attachment folder");
  }
}
