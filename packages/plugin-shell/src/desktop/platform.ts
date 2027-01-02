import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { HttpClient } from "effect/http";

import { layerSaveDialog } from "@zotlit/host-files/desktop/save-dialog.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { layerNodeHttpClient } from "@zotlit/obsidian-desktop/http-client-node.ts";
import { requireElectronRemote } from "@zotlit/obsidian-desktop/require.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import {
  VaultDisk,
  VaultDiskOption,
} from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import {
  layerZoteroHttp,
  ZoteroHttp,
} from "@zotlit/plugin-kernel/zotero-http.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { layerAttachmentImport } from "@zotlit/plugin-services/desktop/attachment-import/service.ts";
import { attachmentPageItems } from "@zotlit/plugin-services/desktop/attachment-import/settings-page.ts";
import {
  databaseFileItem,
  databaseLocationItems,
  databaseSyncItems,
} from "@zotlit/plugin-services/desktop/database/settings-rows.ts";
import { layerLocalServer } from "@zotlit/plugin-services/desktop/local-server/layer.ts";
import { openLogFileItem } from "@zotlit/plugin-services/desktop/log/open-file.ts";
import {
  layerNativeAddon,
  NativeAddon,
} from "@zotlit/plugin-services/desktop/native-addon/service.ts";
import {
  layerProxySetting,
  ProxySetting,
} from "@zotlit/plugin-services/desktop/proxy/service.ts";
import {
  proxyControl,
  proxyItems,
} from "@zotlit/plugin-services/desktop/proxy/settings-rows.ts";
import { layerSearchComponent } from "@zotlit/plugin-services/desktop/search-tokenizer/search-component.ts";
import {
  layerSearchTokenizer,
  SearchTokenizer,
} from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { searchTokenizerDefinition } from "@zotlit/plugin-services/desktop/search-tokenizer/settings-row.ts";
import {
  layerZoteroFileDownload,
  ZoteroFileDownload,
} from "@zotlit/plugin-services/desktop/zotero-files/download.ts";
import { layerZoteroPaperDetails } from "@zotlit/plugin-services/desktop/zotero-files/paper-details.ts";
import {
  layerZoteroPref,
  layerZoteroPrefFiles,
} from "@zotlit/plugin-services/desktop/zotero-pref/layer.ts";
import { AttachmentImport } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { SearchComponent } from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { fileSourceActive } from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import {
  liveUpdatesItems,
  localServerItems,
} from "@zotlit/plugin-services/obsidian/local-server/settings-rows.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { ZoteroPaperDetails } from "@zotlit/plugin-services/obsidian/zotero-files/paper-details.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import {
  layerLastReads,
  LastReads,
} from "@zotlit/plugin-services/obsidian/zotero-writes/last-reads.ts";
import { connectLocal } from "@zotlit/plugin-services/obsidian/zotero-writes/local.ts";
import {
  layerPaperLinks,
  PaperLinks,
} from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerVaultDisk } from "./vault-disk.ts";

import { defineFeature, serviceGroup } from "#obsidian/feature.ts";
import { advancedPageSlots } from "#obsidian/setting-pages/advanced.ts";
import { zoteroPageSlots } from "#obsidian/setting-pages/zotero.ts";

export const desktopPlatform = defineFeature({
  name: "desktop platform",
  services: [
    serviceGroup(
      "FileSystem",
      { provides: [FileSystem.FileSystem] },
      NodeFileSystem.layer,
    ),
    serviceGroup(
      "HostFiles",
      { provides: [HostFiles], requires: [FileSystem.FileSystem] },
      layerSaveDialog,
    ),
    serviceGroup(
      "VaultDisk",
      { provides: [VaultDisk, VaultDiskOption] },
      layerVaultDisk,
    ),
    serviceGroup(
      "ZoteroPref",
      { provides: [ZoteroPref], requires: [FileSystem.FileSystem] },
      layerZoteroPref.pipe(Layer.provide(layerZoteroPrefFiles)),
    ),
    serviceGroup(
      "ProxySetting",
      { provides: [ProxySetting] },
      layerProxySetting,
    ),
    serviceGroup(
      "HttpClient",
      { provides: [HttpClient.HttpClient], requires: [ProxySetting] },
      Layer.unwrap(
        Effect.map(ProxySetting, (proxy) =>
          layerNodeHttpClient({
            proxy: proxy.choice,
            resolveProxy: (url) =>
              requireElectronRemote().session.defaultSession.resolveProxy(url),
            requestUrl: requestUrlHttpClient(),
          }),
        ),
      ),
    ),
    serviceGroup(
      "ZoteroHttp",
      { provides: [ZoteroHttp], requires: [HttpClient.HttpClient] },
      layerZoteroHttp,
    ),
    serviceGroup(
      "ZoteroFileDownload",
      {
        provides: [ZoteroFileDownload],
        requires: [ZoteroHttp, ZoteroPref, ZoteroReads, LibrarySource],
      },
      layerZoteroFileDownload,
    ),
    serviceGroup(
      "ZoteroPaperDetails",
      {
        provides: [ZoteroPaperDetails],
        requires: [ZoteroHttp, ZoteroPref, LibrarySource],
      },
      layerZoteroPaperDetails,
    ),
    serviceGroup(
      "PaperLinks",
      {
        provides: [PaperLinks],
        requires: [HttpClient.HttpClient, ZoteroLocalApi],
      },
      Layer.unwrap(
        Effect.map(ZoteroLocalApi, (api) => layerPaperLinks(connectLocal(api))),
      ),
    ),
    serviceGroup(
      "LastReads",
      {
        provides: [LastReads],
        requires: [HttpClient.HttpClient, ZoteroLocalApi, ZoteroReads],
      },
      Layer.unwrap(
        Effect.map(ZoteroLocalApi, (api) =>
          layerLastReads([connectLocal(api)]),
        ),
      ),
    ),
    serviceGroup(
      "LocalServer",
      {
        provides: [LocalServer],
        requires: [ZoteroPref, NoteIndex, LibrarySource],
      },
      layerLocalServer,
    ),
    serviceGroup(
      "SearchTokenizer",
      {
        provides: [SearchTokenizer],
        requires: [ResourcePackPlatform, FileSystem.FileSystem],
      },
      layerSearchTokenizer,
    ),
    serviceGroup(
      "NativeAddon",
      {
        provides: [NativeAddon],
        requires: [ResourcePackPlatform, FileSystem.FileSystem],
      },
      layerNativeAddon,
    ),
    serviceGroup(
      "SearchComponent",
      {
        provides: [SearchComponent],
        requires: [SearchTokenizer],
      },
      layerSearchComponent,
    ),
    serviceGroup(
      "AttachmentImport",
      {
        provides: [AttachmentImport],
        requires: [
          FileSystem.FileSystem,
          VaultDisk,
          ZoteroPref,
          LibrarySource,
          NativeAddon,
          ZoteroFileDownload,
        ],
      },
      layerAttachmentImport,
    ),
  ],
  settingTab: {
    entries: {
      attachments: (ctx) => [
        {
          type: "page",
          id: "settings_page_attachments",
          name: m.settings_page_attachments(),
          desc: m.settings_page_attachments_desc(),
          items: attachmentPageItems(ctx),
        },
      ],
    },
    slots: {
      [zoteroPageSlots.database]: (ctx) => [
        {
          type: "group",
          id: "settings_zotero_database",
          visible: () => fileSourceActive(ctx),
          items: [
            databaseFileItem(ctx),
            {
              type: "page",
              id: "settings_page_zotero_location",
              name: m.settings_page_zotero_location(),
              desc: m.settings_page_zotero_location_desc(),
              items: databaseLocationItems(ctx),
            },
          ],
        },
      ],
      [zoteroPageSlots.sync]: (ctx) => [
        {
          type: "group",
          id: "settings_zotero_sync",
          heading: m.settings_zotero_sync_heading(),
          visible: () => fileSourceActive(ctx),
          items: databaseSyncItems(liveUpdatesItems(ctx)),
        },
      ],
      [zoteroPageSlots.search]: (ctx) => [searchTokenizerDefinition(ctx)],
      [advancedPageSlots.localServer]: (ctx) => [
        {
          type: "group",
          id: "settings_advanced_local_server",
          heading: m.settings_advanced_local_server_heading(),
          items: localServerItems(ctx),
        },
      ],
      [advancedPageSlots.onlineLibrary]: (ctx) => proxyItems(ctx),
      "advanced.log-file": (ctx) => [openLogFileItem(ctx)],
    },
    controls: [proxyControl],
    rebuild: [
      Effect.map(LocalServer, (server) =>
        Stream.drop(server.effectivePortChanges, 1),
      ),
    ],
  },
  handles: ({ read }) => ({
    zoteroPref: read(ZoteroPref),
    localServer: read(LocalServer),
    fileSystem: read(FileSystem.FileSystem),
  }),
});
