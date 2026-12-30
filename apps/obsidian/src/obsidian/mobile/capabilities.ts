import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";
import attachmentStoreWorker from "virtual:attachment-store-worker";
import citationEngineWorker from "virtual:citation-engine-worker";

import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  CitationEngine,
  layerCitationEngine,
} from "@zotlit/citations/obsidian/citation-engine/service.ts";
import {
  CitationStyles,
  layerDefaultCitationStyle,
} from "@zotlit/citations/obsidian/pandoc/citation-styles.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { FileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { layerAttachmentStore } from "@zotlit/plugin-services/obsidian/attachment-file/service.ts";
import {
  attachmentSpaceItems,
  fileSyncItems,
  webDavControl,
} from "@zotlit/plugin-services/obsidian/attachment-file/settings-rows.ts";
import {
  AttachmentSpace,
  layerAttachmentSpace,
} from "@zotlit/plugin-services/obsidian/attachment-file/space.ts";
import {
  layerWebDavAccount,
  WebDavAccount,
} from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import {
  layerWebLibrarySource,
  LibrarySource,
  ReplicaRoot,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
import {
  extendFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { zoteroPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/zotero.ts";
import {
  layerQueryService,
  QueryService,
} from "@zotlit/query-views/obsidian/item-query/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerMobileFileSync } from "./file-sync.ts";
import {
  KeepOnDevice,
  keepFileMenu,
  layerKeepOnDevice,
} from "./keep-on-device.ts";
import { layerKeepPaneMenu } from "./keep-pane-menu.ts";
import { mobileLibrarySourcePorts } from "./library-source.ts";
import {
  layerMobileTargetOpener,
  MobileOpens,
  openAttachmentKeys,
} from "./open-attachment.ts";
import { mobileStandIns } from "./stand-ins.ts";

import { onlineLibraryCapabilities } from "#obsidian/online-library.ts";
import { layerWebReplicaRoot } from "#obsidian/zotero-reads/library-source-web.ts";
import { ZoteroReadsWebWorker } from "#obsidian/zotero-reads/web-worker-client.ts";

export const mobileCapabilities = extendFeature(onlineLibraryCapabilities, {
  services: [
    serviceGroup(
      "ReplicaRoot",
      {
        provides: [ReplicaRoot],
        requires: [ZoteroReadsWebWorker, HttpClient.HttpClient],
      },
      layerWebReplicaRoot,
    ),
    serviceGroup(
      "LibrarySource",
      {
        provides: [LibrarySource],
        requires: [
          AccountZotero,
          ResourcePackPlatform,
          Workspace,
          ReplicaRoot,
          HttpClient.HttpClient,
        ],
      },
      Layer.unwrap(
        Effect.map(mobileLibrarySourcePorts, (ports) =>
          layerWebLibrarySource(ports),
        ),
      ),
    ),
    serviceGroup(
      "QueryService",
      {
        provides: [QueryService],
        requires: [
          LibraryScope,
          UseLedger,
          VaultDiskOption,
          ZoteroPref,
          ZoteroReads,
        ],
      },
      Layer.unwrap(
        Effect.map(PluginHost, (host) =>
          layerQueryService({
            pluginVersion: host.version,
            exports: undefined,
          }),
        ),
      ),
    ),
    serviceGroup(
      "CitationEngine",
      { provides: [CitationEngine], requires: [ResourcePackPlatform] },
      layerCitationEngine(citationEngineWorker, {
        idleTimeToLive: "30 seconds",
      }),
    ),
    serviceGroup(
      "CitationStyles",
      { provides: [CitationStyles] },
      layerDefaultCitationStyle,
    ),
    serviceGroup(
      "AttachmentStore",
      { provides: [AttachmentStore], requires: [ResourcePackPlatform] },
      layerAttachmentStore(attachmentStoreWorker),
    ),
    serviceGroup(
      "AttachmentSpace",
      { provides: [AttachmentSpace], requires: [AttachmentStore] },
      layerAttachmentSpace(
        Effect.flatMap(Workspace, (workspace) =>
          Effect.map(workspace.leaves, (leaves) => openAttachmentKeys(leaves)),
        ),
      ),
    ),
    serviceGroup(
      "WebDavAccount",
      { provides: [WebDavAccount], requires: [] },
      layerWebDavAccount,
    ),
    serviceGroup(
      "FileSync",
      {
        provides: [FileSync],
        requires: [
          CloudFiles,
          AccountPlan,
          LibrarySource,
          WebDavAccount,
          HttpClient.HttpClient,
        ],
      },
      layerMobileFileSync,
    ),
    serviceGroup(
      "TargetOpener",
      {
        provides: [TargetOpener, MobileOpens],
        requires: [
          Workspace,
          LibrarySource,
          ReaderConnection,
          AccountEntry,
          FileSync,
          AttachmentStore,
          AttachmentSpace,
        ],
      },
      layerMobileTargetOpener,
    ),
    serviceGroup(
      "KeepOnDevice",
      {
        provides: [KeepOnDevice],
        requires: [
          ZoteroReads,
          AccountEntry,
          FileSync,
          AttachmentStore,
          AttachmentSpace,
        ],
      },
      layerKeepOnDevice(),
    ),
    ...mobileStandIns,
  ],
  registrations: [registration("KeepPaneMenu", layerKeepPaneMenu)],
  settingTab: {
    slots: {
      [zoteroPageSlots.source]: (ctx) => fileSyncItems(ctx),
      [zoteroPageSlots.sync]: (ctx) => attachmentSpaceItems(ctx),
    },
    controls: [webDavControl],
  },
  onload: ({ bridge, read }) => ({
    fileMenu: {
      "keep-on-device": keepFileMenu(read(KeepOnDevice), bridge),
    },
  }),
});
