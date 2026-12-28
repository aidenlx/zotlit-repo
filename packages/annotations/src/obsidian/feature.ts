import { Effect, Layer, Option } from "effect";

import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import {
  defineFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { zoteroPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/zotero.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { blockedNotice } from "./annot-view/card-verbs.ts";
import { AnnotationNoteActions } from "./annot-view/note-actions.ts";
import { AnnotationViewReveal } from "./annot-view/view-reveal.ts";
import { zoteroEditingRow } from "./annotation-repository/editing-settings-row.ts";
import { annotationHistoryFileMenu } from "./annotation-repository/menu.ts";
import { bindCapabilityNotices } from "./annotation-repository/notices-handle.ts";
import {
  CapabilityNotices,
  layerCapabilityNotices,
} from "./annotation-repository/notices.ts";
import { onlineEditingRow } from "./annotation-repository/online-editing-row.ts";
import { layerOnlineAnnotations } from "./annotation-repository/online/layer.ts";
import {
  AnnotationRepository,
  layerAnnotationRepository,
} from "./annotation-repository/service.ts";
import { registerFileLinkCapture } from "./attachment-open/capture.ts";
import { TargetOpener } from "./attachment-open/open-target.ts";
import {
  ExcerptDisplays,
  layerExcerptDisplays,
} from "./excerpt-image/display.ts";
import {
  ExcerptReaders,
  layerExcerptReaders,
} from "./excerpt-image/reader-borrow.ts";
import { ExcerptImageService } from "./excerpt-image/service.ts";
import {
  layerPdfAnnotationEditor,
  PdfAnnotationEditor,
} from "./pdf-annotation-editor/service.ts";
import { readerPageItems } from "./pdf-annotation-editor/settings-page.ts";
import { readerSettings } from "./pdf-annotation-editor/settings.ts";
import { layerZotlitPdfReader, ZotlitPdfReader } from "./pdf-reader/service.ts";
import { pdfTextSettings } from "./pdf-text/settings.ts";
import { readerHandshake } from "./reader-connection/handshake.ts";
import {
  layerReaderConnection,
  ReaderConnection,
} from "./reader-connection/service.ts";

const editsOnline = ({ active }: Pick<LibrarySource["Service"], "active">) =>
  active === "web-api";

const layerLocalAnnotations = Layer.merge(
  layerAnnotationRepository(),
  Layer.succeed(UnsentLibrary, UnsentLibrary.of(Option.none())),
);

export const annotations = defineFeature({
  name: "annotations",
  settings: [readerSettings, pdfTextSettings],
  services: [
    serviceGroup(
      "ReaderConnection",
      { provides: [ReaderConnection] },
      Layer.unwrap(
        Effect.gen(function* () {
          const host = yield* PluginHost;
          return layerReaderConnection(
            readerHandshake(host.app, host.manifest.id),
          );
        }),
      ),
    ),
    serviceGroup(
      "ZotlitPdfReader",
      {
        provides: [ZotlitPdfReader],
        requires: [ReaderConnection, AttachmentResolver],
      },
      layerZotlitPdfReader,
    ),
    serviceGroup(
      "ExcerptReaders",
      { provides: [ExcerptReaders] },
      layerExcerptReaders,
    ),
    serviceGroup(
      "ExcerptDisplays",
      {
        provides: [ExcerptDisplays],
        requires: [ExcerptImageService, QueryClients, ReaderConnection],
      },
      layerExcerptDisplays,
    ),
    serviceGroup(
      "AnnotationRepository",
      {
        provides: [AnnotationRepository, UnsentLibrary],
        requires: [
          ExcerptImageService,
          LibrarySource,
          ZoteroReads,
          TargetOpener,
          AnnotationViewReveal,
          QueryClients,
          ZoteroLocalApi,
          ZoteroPref,
        ],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const host = yield* PluginHost;
          const source = yield* LibrarySource;
          const layer: Layer.Layer<
            AnnotationRepository | UnsentLibrary,
            never,
            | Layer.Services<typeof layerLocalAnnotations>
            | Layer.Services<ReturnType<typeof layerOnlineAnnotations>>
          > = editsOnline(source)
            ? layerOnlineAnnotations(source, host.app)
            : layerLocalAnnotations;
          return layer;
        }),
      ),
    ),
    serviceGroup(
      "CapabilityNotices",
      {
        provides: [CapabilityNotices],
        requires: [
          AnnotationRepository,
          LibrarySource,
          UnsentLibrary,
          ZoteroLocalApi,
          AnnotationViewReveal,
        ],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const host = yield* PluginHost;
          const view = yield* AnnotationViewReveal;
          const source = yield* LibrarySource;
          return layerCapabilityNotices({
            openEditingSettings: () =>
              revealSetting(
                host.app,
                host.manifest.id,
                "settings_zotero_editing",
              ),
            cardShown: view.cardShown,
            revealAnnotation: view.revealAnnotation,
            online: editsOnline(source) ? source : null,
          });
        }),
      ),
    ),
    serviceGroup(
      "PdfAnnotationEditor",
      {
        provides: [PdfAnnotationEditor],
        requires: [
          AnnotationNoteActions,
          AnnotationViewReveal,
          ExcerptReaders,
          AnnotationRepository,
          AttachmentResolver,
          CapabilityNotices,
          NoteIndex,
          ReaderConnection,
          UseLedger,
          VaultDiskOption,
          ZoteroLocalApi,
          ZoteroPref,
          ZoteroReads,
        ],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const view = yield* AnnotationViewReveal;
          const readers = yield* ExcerptReaders;
          return layerPdfAnnotationEditor({
            revealAnnotation: view.revealAnnotation,
            blockedPress: blockedNotice,
            readers,
          });
        }),
      ),
    ),
  ],
  settingTab: {
    entries: { reader: (ctx) => [readerPage(ctx)] },
    slots: {
      [zoteroPageSlots.editing]: (ctx) => [
        {
          type: "group",
          id: "settings_zotero_editing_group",
          heading: m.settings_zotero_editing_heading(),
          items: [
            ctx.tab.sync(
              Effect.map(LibrarySource, (source) => editsOnline(source)),
            )
              ? onlineEditingRow(ctx)
              : zoteroEditingRow(ctx),
          ],
        },
      ],
    },
  },
  handles: ({ bridge, read }) => ({
    annotationRepository: read(AnnotationRepository),
    capabilityNotices: bindCapabilityNotices(bridge, read(CapabilityNotices)),
    pdfAnnotationEditor: read(PdfAnnotationEditor),
    pdfReader: read(ZotlitPdfReader),
  }),
  onload: ({ bridge, read, stack }) => {
    void stack.use(
      registerFileLinkCapture({
        opener: read(TargetOpener),
        attachments: read(AttachmentResolver),
        settings: read(PluginSettings),
        bridge,
      }),
    );
    const annotationRepository = read(AnnotationRepository);
    const pdfAnnotationEditor = read(PdfAnnotationEditor);
    return {
      fileMenu: {
        "annotation-history": annotationHistoryFileMenu({
          annotations: annotationRepository,
          bridge,
          surfaceFor: (leaf) =>
            bridge.runSync(pdfAnnotationEditor.bindingFor(leaf.view)),
        }),
      },
    };
  },
});

function readerPage(ctx: SettingTabContext) {
  return {
    type: "page" as const,
    id: "settings_page_reader",
    name: m.settings_page_reader(),
    desc: m.settings_page_reader_desc(),
    items: readerPageItems(ctx),
  };
}
