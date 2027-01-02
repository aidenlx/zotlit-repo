import { noExcerpts } from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import { effectImageResolver } from "@zotlit/annotations/__fixtures__/excerpt-image/service.ts";
import { layerReaderRefusingLoads } from "@zotlit/annotations/__fixtures__/pdf-engine.ts";
import type { ExcerptImageFixture } from "@zotlit/annotations/__fixtures__/excerpt-image/service.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Context, Effect, Layer, Stream } from "effect";
import type { TFile } from "obsidian";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { layerVaultDiskOver } from "@zotlit/plugin-shell/desktop/__fixtures__/vault-disk.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { FileManagerSource } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { MetadataCacheSource } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type { VaultSource } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { WorkspaceSource } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { layerAttachmentImportOver } from "@zotlit/plugin-services/desktop/attachment-import/__fixtures__/attachment-import.ts";
import { AttachmentImport } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { ExcerptImageService } from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { layerExcerptPreparation } from "@zotlit/annotations/desktop/excerpt-image/prepare.ts";
import type {
  NoteExcerptOptions,
  PreparedExcerpts,
} from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { layerNoteImporter, NoteImporter, NoteParser } from "#desktop/note-import/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { Profile } from "#obsidian/profile/service.ts";
import type { ProfileReader } from "#obsidian/profile/service.ts";
import { Template } from "#obsidian/template/service.ts";
import type { TemplateOperations } from "#obsidian/template/service.ts";
import type { Settings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { DownloadAnswer } from "@zotlit/plugin-services/__fixtures__/zotero-file-download.ts";
import { layerZoteroDownloads } from "@zotlit/plugin-services/__fixtures__/zotero-file-download.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { childNoteParser } from "#__fixtures__/note-import/child-note.ts";
import { templatesReady } from "#__fixtures__/compiled-templates.ts";

export interface RealAttachmentImport {
  readonly settings: Pick<
    Settings,
    "attachment.zotero-images" | "attachment.folder-path"
  >;
  readonly fileManager: FileManagerSource;
  readonly basePath: string;
}

export interface RealExcerptPreparation {
  readonly resolver: Pick<ExcerptImageFixture, "operation" | "resolve">;
  readonly fileManager: FileManagerSource;
  readonly metadataCache?: MetadataCacheSource;
}

export interface ImporterFakes {
  readonly excerptImages?:
    | ((options: NoteExcerptOptions) => PreparedExcerpts)
    | RealExcerptPreparation;
  readonly attachmentImport:
    | Pick<AttachmentImport["Service"], "prepare">
    | RealAttachmentImport;
  readonly vault: VaultSource;
  readonly workspace?: WorkspaceSource;
  readonly profile: Pick<ProfileReader, "resolveProfile" | "profileOf">;
  readonly noteIndex: {
    getImportedNoteByNoteKey(noteKey: string): TFile[];
    getNotesByItemKey(indexedKey: string): TFile[];
  };
  readonly template: Pick<
    TemplateOperations,
    "render" | "renderCitation" | "renderProfileAnnotation"
  >;
  readonly zoteroPref: Pick<
    ZoteroPrefSnapshot,
    "dataDir" | "baseAttachmentPath"
  >;
  readonly downloadAnswer?: DownloadAnswer;
}

export function layerNoteImporterOver(
  fakes: ImporterFakes,
): Layer.Layer<NoteImporter> {
  const current = Effect.sync(() =>
    stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
      dataDir: fakes.zoteroPref.dataDir,
      baseAttachmentPath: fakes.zoteroPref.baseAttachmentPath,
    }),
  );
  const attachments = fakes.attachmentImport;
  return layerNoteImporter.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerExcerptPreparationOver(fakes, current),
        "prepare" in attachments
          ? Layer.mock(AttachmentImport, { prepare: attachments.prepare })
          : layerAttachmentImportOver({
              defaults,
              settings: attachments.settings,
              pref: { current, changes: Stream.empty },
              host: { vault: fakes.vault, fileManager: attachments.fileManager },
              basePath: attachments.basePath,
              downloadAnswer: fakes.downloadAnswer,
            }),
        layerHost({ vault: fakes.vault, workspace: fakes.workspace }),
        Layer.mock(Profile, {
          resolveProfile: (selector) =>
            Effect.sync(() => fakes.profile.resolveProfile(selector)),
          profileOf: (file) => Effect.sync(() => fakes.profile.profileOf(file)),
        }),
        Layer.mock(NoteIndex, {
          getImportedNoteByNoteKey: (noteKey) =>
            Effect.sync(() => fakes.noteIndex.getImportedNoteByNoteKey(noteKey)),
          getNotesByItemKey: (indexedKey) =>
            Effect.sync(() => fakes.noteIndex.getNotesByItemKey(indexedKey)),
        }),
        Layer.mock(Template, {
          ...templatesReady(),
          render: (name, data) =>
            Effect.sync(() => fakes.template.render(name, data)),
          renderCitation: (refs, variant) =>
            Effect.sync(() => fakes.template.renderCitation(refs, variant)),
          renderProfileAnnotation: (data, options) =>
            Effect.sync(() =>
              fakes.template.renderProfileAnnotation(data, options),
            ),
        }),
        Layer.mock(ZoteroPref, { current, get: () => Effect.undefined }),
        Layer.succeed(NoteParser, childNoteParser),
      ),
    ),
  );
}

export const noteImporterOver = (fakes: ImporterFakes) =>
  Effect.map(Layer.build(layerNoteImporterOver(fakes)), (context) =>
    Context.get(context, NoteImporter),
  );

function layerExcerptPreparationOver(
  fakes: ImporterFakes,
  current: Effect.Effect<ZoteroPrefSnapshot>,
): Layer.Layer<ExcerptPreparation> {
  const excerpts = fakes.excerptImages;
  if (excerpts === undefined || typeof excerpts === "function")
    return Layer.mock(ExcerptPreparation, {
      forNote: (options) =>
        Effect.sync(() => (excerpts ? excerpts(options) : noExcerpts())),
    });
  return layerExcerptPreparation.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerHost({
          vault: fakes.vault,
          workspace: fakes.workspace,
          fileManager: excerpts.fileManager,
          metadataCache: excerpts.metadataCache,
        }),
        layerVaultDiskOver(fakes.vault),
        NodeFileSystem.layer,
        layerZoteroDownloads(fakes.downloadAnswer),
        layerReaderRefusingLoads,
        Layer.mock(ZoteroPref, { current, get: () => Effect.undefined }),
        Layer.succeed(
          ExcerptImageService,
          stubService<ExcerptImageService["Service"]>("ExcerptImages", {
            ...effectImageResolver(excerpts.resolver),
          }),
        ),
      ),
    ),
  );
}
