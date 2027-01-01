import { Effect, FileSystem, Layer } from "effect";
import { HttpClient } from "effect/http";
import attachmentStoreWorker from "virtual:attachment-store-worker";
import citationEngineWorker from "virtual:citation-engine-worker";

import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  CitationEngine,
  layerCitationEngine,
} from "@zotlit/citations/obsidian/citation-engine/service.ts";
import { CitekeyNoteActions } from "@zotlit/citations/obsidian/citekey-editor/note-actions.ts";
import {
  CitationStyles,
  layerDefaultCitationStyle,
} from "@zotlit/citations/obsidian/pandoc/citation-styles.ts";
import { layerShareSheet } from "@zotlit/host-files/mobile/share-sheet.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { layerCitekeyNoteActions } from "@zotlit/notes/obsidian/note-feature/citekey-actions.ts";
import { NoteFeature } from "@zotlit/notes/obsidian/note-feature/service.ts";
import { addSwitchProfileActions } from "@zotlit/notes/obsidian/note-feature/switch-actions.ts";
import { bindSwitchProfile } from "@zotlit/notes/obsidian/note-feature/switch-view.ts";
import type { SwitchProfileServices } from "@zotlit/notes/obsidian/note-feature/switch-view.ts";
import {
  addUpdateCommands,
  addUpdateMenuItems,
} from "@zotlit/notes/obsidian/note-feature/update-actions.ts";
import { bindUpdateNote } from "@zotlit/notes/obsidian/note-feature/update-single.ts";
import { layerProfileActions } from "@zotlit/notes/obsidian/profile/actions.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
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
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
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
import { layerLiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-port-layers.ts";
import { LiteratureNoteNavigation } from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerMobileFileSync } from "./file-sync.ts";
import {
  KeepOnDevice,
  keepFileMenu,
  layerKeepOnDevice,
} from "./keep-on-device.ts";
import { layerKeepPaneMenu } from "./keep-pane-menu.ts";
import { mobileLibrarySourcePorts } from "./library-source.ts";
import { mobileCreation, mobileProfileHost } from "./note-creation.ts";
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
    serviceGroup("HostFiles", { provides: [HostFiles] }, layerShareSheet),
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
    serviceGroup(
      "LiteratureNoteNavigation",
      { provides: [LiteratureNoteNavigation] },
      Layer.unwrap(
        Effect.map(ObsidianApp, (app) =>
          layerLiteratureNoteNavigation(mobileCreation(app)),
        ),
      ),
    ),
    serviceGroup(
      "CitekeyNoteActions",
      {
        provides: [CitekeyNoteActions],
        requires: [
          ExcerptPreparation,
          FileSystem.FileSystem,
          HostFiles,
          LibraryScope,
          NoteFeature,
          NoteIndex,
          Profile,
          Template,
          ZoteroPref,
          ZoteroReads,
        ],
      },
      Layer.unwrap(
        Effect.map(ObsidianApp, (app) =>
          layerCitekeyNoteActions(mobileCreation(app)),
        ),
      ),
    ),
    ...mobileStandIns,
  ],
  registrations: [
    registration("KeepPaneMenu", layerKeepPaneMenu),
    registration("ProfileActions", layerProfileActions(mobileProfileHost)),
  ],
  settingTab: {
    slots: {
      [zoteroPageSlots.source]: (ctx) => fileSyncItems(ctx),
      [zoteroPageSlots.sync]: (ctx) => attachmentSpaceItems(ctx),
    },
    controls: [webDavControl],
  },
  onload: ({ plugin, app, bridge, read }) => {
    const updateNote = bindUpdateNote(
      bridge,
      read(Effect.context<NoteFeature | Notifier>()),
      mobileCreation(app),
    );
    addUpdateCommands(plugin, updateNote);
    addSwitchProfileActions(
      plugin,
      bindSwitchProfile(
        bridge,
        read(Effect.context<SwitchProfileServices>()),
        mobileCreation(app),
      ),
    );
    return {
      fileMenu: {
        "note-feature": (menu, { file, itemKey }) => {
          if (itemKey) addUpdateMenuItems(menu, { file, itemKey }, updateNote);
        },
        "keep-on-device": keepFileMenu(read(KeepOnDevice), bridge),
      },
    };
  },
});
