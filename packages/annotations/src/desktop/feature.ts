import type { LiteratureNoteServices } from "#obsidian/attachment-open/literature-note.ts";
import { Effect, FileSystem, Layer } from "effect";

import { CloudPdfTexts } from "@zotlit/obsidian-kit/cloud-pdf-texts.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  extendFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import type { FeatureContext } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { advancedPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/advanced.ts";
import { zoteroPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/zotero.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import {
  openWithSystem,
  registerFileLinkCapture,
} from "./attachment-open/capture.ts";
import { attachmentLink } from "./attachment-open/link.ts";
import { layerTargetOpener } from "./attachment-open/open-target.ts";
import { excerptCacheClearItem } from "./excerpt-image/clear-cache.ts";
import { layerExcerptImages } from "./excerpt-image/layer.ts";
import {
  ExcerptPreparation,
  layerExcerptPreparation,
} from "./excerpt-image/prepare.ts";
import { layerAnnotationImageCli } from "./excerpt-image/register-cli.ts";
import { layerExcerptRevalidation } from "./excerpt-image/revalidation.ts";
import { layerPdfTextSync } from "./pdf-text/cloud-sync.ts";
import { layerGeneratedOutlines } from "./pdf-text/generated-outline.ts";
import { layerPdfTextReading } from "./pdf-text/reading.ts";
import { pdfReadingRow } from "./pdf-text/settings-row.ts";
import { storedMd5 } from "./pdf-text/stored-md5.ts";
import { pdfTextSyncRow } from "./pdf-text/sync-row.ts";

import { addAttachmentOpenActions } from "#obsidian/attachment-open/actions.ts";
import { bindLiteratureNoteAttachments } from "#obsidian/attachment-open/handle.ts";
import { attachmentOpenFileMenu } from "#obsidian/attachment-open/menu.ts";
import {
  PdfTargetReader,
  TargetOpener,
} from "#obsidian/attachment-open/open-target.ts";
import { openTargetCommand } from "#obsidian/attachment-open/view-opener.ts";
import { ExcerptDisplays } from "#obsidian/excerpt-image/display.ts";
import { ExcerptReaders } from "#obsidian/excerpt-image/reader-borrow.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import { openExcerptStore } from "#obsidian/excerpt-image/store.ts";
import { annotations as obsidianAnnotations } from "#obsidian/feature.ts";
import { PdfTextSync } from "#obsidian/pdf-text/cloud-sync.ts";
import { PdfTextReading } from "#obsidian/pdf-text/service.ts";
import { ReaderConnection } from "#obsidian/reader-connection/service.ts";

export const literatureNoteAttachmentsOf = ({
  bridge,
  read,
}: Pick<FeatureContext, "bridge" | "read">) =>
  bindLiteratureNoteAttachments(
    bridge,
    read(Effect.context<LiteratureNoteServices>()),
  );

const attachmentOpenDeps = (ctx: FeatureContext) => ({
  app: ctx.app,
  attachments: literatureNoteAttachmentsOf(ctx),
  opener: ctx.read(TargetOpener),
  bridge: ctx.bridge,
});

export const annotations = extendFeature(obsidianAnnotations, {
  services: [
    serviceGroup(
      "TargetOpener",
      {
        provides: [TargetOpener],
        requires: [
          PdfTargetReader,
          AttachmentResolver,
          VaultDisk,
          FileSystem.FileSystem,
          ZoteroReads,
        ],
      },
      layerTargetOpener({
        reader: PdfTargetReader,
        native: openWithSystem,
        md5Of: storedMd5,
      }),
    ),
    serviceGroup(
      "ExcerptImages",
      {
        provides: [ExcerptImageService],
        requires: [ExcerptReaders, FileSystem.FileSystem, ReaderConnection],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const host = yield* PluginHost;
          const readers = yield* ExcerptReaders;
          return layerExcerptImages({
            openStore: () => openExcerptStore(host.app.appId),
            readers,
          });
        }),
      ),
    ),
    serviceGroup(
      "ExcerptPreparation",
      {
        provides: [ExcerptPreparation],
        requires: [
          ExcerptImageService,
          FileSystem.FileSystem,
          VaultDisk,
          ZoteroPref,
          LibrarySource,
        ],
      },
      layerExcerptPreparation,
    ),
    serviceGroup(
      "PdfTextReading",
      {
        provides: [PdfTextReading],
        requires: [
          AttachmentResolver,
          ReaderConnection,
          Workspace,
          ZoteroReads,
        ],
      },
      layerPdfTextReading,
    ),
    serviceGroup(
      "PdfTextSync",
      {
        provides: [PdfTextSync],
        requires: [CloudPdfTexts, PdfTextReading, ZoteroReads],
      },
      layerPdfTextSync,
    ),
  ],
  registrations: [
    registration("AnnotationImageCli", layerAnnotationImageCli),
    registration("ExcerptRevalidation", layerExcerptRevalidation),
    registration("GeneratedOutlines", layerGeneratedOutlines),
  ],
  protocol: [attachmentLink()],
  settingTab: {
    slots: {
      [advancedPageSlots.recovery]: (ctx) => [excerptCacheClearItem(ctx)],
      [zoteroPageSlots.search]: (ctx) => [
        pdfReadingRow(ctx),
        pdfTextSyncRow(ctx),
      ],
    },
  },
  handles: (ctx) => {
    const { read } = ctx;
    return {
      excerptImage: read(ExcerptImageService),
      excerptDisplay: read(ExcerptDisplays),
      targetOpener: read(TargetOpener),
      pdfTextReading: read(PdfTextReading),
      pdfTextSync: read(PdfTextSync),
      literatureNoteAttachments: literatureNoteAttachmentsOf(ctx),
    };
  },
  onload: (ctx) => {
    const { plugin, bridge, read, stack } = ctx;
    const deps = attachmentOpenDeps(ctx);
    addAttachmentOpenActions(plugin, deps);
    void stack.use(
      registerFileLinkCapture({
        opener: read(TargetOpener),
        attachments: read(AttachmentResolver),
        settings: read(PluginSettings),
        bridge,
      }),
    );
    stack.defer(read(ViewRegistry).mount(openTargetCommand));
    return { fileMenu: { "attachment-open": attachmentOpenFileMenu(deps) } };
  },
});
