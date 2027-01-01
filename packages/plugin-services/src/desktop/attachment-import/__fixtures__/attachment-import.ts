import type { DownloadAnswer } from "#__fixtures__/zotero-file-download.ts";
import type { ZoteroFileProblem, ZoteroFilesRefused } from "#core/zotero-files/refusal.ts";
import type { ZoteroPrefSnapshot } from "#core/zotero-pref/service.ts";
import type {
  AttachmentImportBatch,
  NoteImageSource,
} from "#obsidian/attachment-import/tag.ts";
import type { Settings } from "#obsidian/settings/service.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import type { FileSystem } from "effect";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { basename, join } from "node:path";

import { refusedClone } from "@zotlit/obsidian-desktop/__fixtures__/clone-file.ts";
import type { CloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import type { HostSources } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { layerTestVaultDisk } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault-disk.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";

import { layerAttachmentImport } from "#desktop/attachment-import/service.ts";

import { layerZoteroDownloads } from "#__fixtures__/zotero-file-download.ts";
import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { NativeAddon } from "#desktop/native-addon/service.ts";
import { AttachmentImport } from "#obsidian/attachment-import/tag.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";
import { UNRECORDED_ZOTERO_FILE } from "#obsidian/zotero-files/file-record.ts";

export function noteImage(
  path: string | null,
  options: Partial<
    Pick<NoteImageSource, "origin" | "vaultName" | "record"> & { key: string }
  > = {},
): NoteImageSource {
  const {
    key = "IMG12345",
    vaultName = path === null ? "image.png" : basename(path),
    ...rest
  } = options;
  return {
    subject: { kind: "file", key, name: vaultName },
    path,
    origin: "storage",
    record: UNRECORDED_ZOTERO_FILE,
    ...rest,
    vaultName,
  };
}

export const refusedProblems = (
  batch: AttachmentImportBatch,
): Effect.Effect<
  readonly ZoteroFileProblem[],
  Exclude<Effect.Error<ReturnType<AttachmentImportBatch["commit"]>>, ZoteroFilesRefused>
> =>
  batch.commit().pipe(
    Effect.as([]),
    Effect.catchTag("ZoteroFilesRefused", ({ refusals }) =>
      Effect.succeed(refusals.map(({ problem }) => problem)),
    ),
  );

export interface ZoteroLocation {
  readonly dataDir: string;
  readonly baseAttachmentPath: string | null;
}

export function snapshotAt(location: ZoteroLocation): ZoteroPrefSnapshot {
  return {
    state: "ready",
    prefs: new Map(),
    resolvedProfileDir: null,
    profileDirOverride: null,
    dataDirOverride: null,
    dataDir: location.dataDir,
    databasePath: join(location.dataDir, "zotero.sqlite"),
    sourceId: null,
    acceptedSourceIds: [],
    baseAttachmentPath: location.baseAttachmentPath,
    httpPort: null,
  };
}

export function layerAttachmentImportOver(options: {
  readonly defaults: Readonly<Settings>;
  readonly settings: Pick<
    Settings,
    "attachment.zotero-images" | "attachment.folder-path"
  >;
  readonly pref: Pick<ZoteroPref["Service"], "current" | "changes">;
  readonly host: HostSources;
  readonly basePath: string;
  readonly clone?: CloneMethod;
  readonly fileSystem?: Layer.Layer<FileSystem.FileSystem>;
  readonly graph?: Layer.Layer<GraphBuilt>;
  readonly downloadAnswer?: DownloadAnswer | undefined;
}): Layer.Layer<AttachmentImport> {
  return layerAttachmentImport.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(PluginSettings, {
          current: Effect.succeed({ ...options.defaults, ...options.settings }),
          changes: Stream.empty,
        }),
        Layer.mock(ZoteroPref, options.pref),
        layerHost(options.host),
        layerTestObsidianEnv(),
        layerTestVaultDisk({ basePath: options.basePath }),
        Layer.mock(NativeAddon, {
          cloneMethod: Effect.succeed(options.clone ?? refusedClone),
        }),
        options.fileSystem ?? NodeFileSystem.layer,
        options.graph ?? layerBuiltGraph,
        layerZoteroDownloads(options.downloadAnswer),
      ),
    ),
  );
}

export interface AttachmentImportFixtureOptions extends ZoteroLocation {
  readonly defaults: Readonly<Settings>;
  readonly images?: Settings["attachment.zotero-images"];
  readonly folderPath?: string | null;
  readonly basePath?: string;
  readonly storage?: MemoryDeviceStorage;
  readonly clone?: CloneMethod;
  readonly fileSystem?: Layer.Layer<FileSystem.FileSystem>;
  readonly graph?: Layer.Layer<GraphBuilt>;
  readonly downloadAnswer?: DownloadAnswer;
}

export const attachmentImportFixture = Effect.fn("attachmentImportFixture")(
  function* (options: AttachmentImportFixtureOptions) {
    const pref = yield* SubscriptionRef.make(snapshotAt(options));
    const storage = options.storage ?? new MemoryDeviceStorage();
    const vault = new MemoryVault();
    vault.addFolder("Attachments");
    const context = yield* Layer.build(
      layerAttachmentImportOver({
        defaults: options.defaults,
        settings: {
          "attachment.zotero-images": options.images ?? "copy",
          "attachment.folder-path":
            options.folderPath === undefined
              ? "Attachments"
              : options.folderPath,
        },
        pref: {
          current: SubscriptionRef.get(pref),
          changes: SubscriptionRef.changes(pref),
        },
        host: {
          deviceStorage: storage,
          vault,
          fileManager: new MemoryFileManager(),
        },
        basePath: options.basePath ?? "/vault",
        ...(options.clone ? { clone: options.clone } : {}),
        ...(options.fileSystem ? { fileSystem: options.fileSystem } : {}),
        ...(options.graph ? { graph: options.graph } : {}),
        ...(options.downloadAnswer
          ? { downloadAnswer: options.downloadAnswer }
          : {}),
      }),
    );
    return {
      service: Context.get(context, AttachmentImport),
      vault,
      storage,
      moveZotero: (location: ZoteroLocation, { announce = true } = {}) =>
        SubscriptionRef.update(pref, (before) => ({
          ...snapshotAt(location),
          prefs: announce ? new Map() : before.prefs,
        })),
    };
  },
);
