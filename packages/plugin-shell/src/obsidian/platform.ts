import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { attachmentSettings } from "@zotlit/plugin-services/core/attachment-import/settings.ts";
import { databaseSettings } from "@zotlit/plugin-services/core/database/settings.ts";
import { itemLookupSettings } from "@zotlit/plugin-services/core/item-lookup/settings.ts";
import { libraryScopeSettings } from "@zotlit/plugin-services/core/library-scope/settings.ts";
import { serverSettings } from "@zotlit/plugin-services/core/local-server/settings.ts";
import {
  layerQueryClients,
  QueryClients,
} from "@zotlit/plugin-services/core/query-client/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import {
  AttachmentResolver,
  layerAttachmentResolver,
} from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { layerDatabaseActions } from "@zotlit/plugin-services/obsidian/database/actions.ts";
import { libraryTagNamesOf } from "@zotlit/plugin-services/obsidian/database/library-tag-names.ts";
import { addIndexedKeyActions } from "@zotlit/plugin-services/obsidian/indexed-key/actions.ts";
import { indexedKeyFileMenu } from "@zotlit/plugin-services/obsidian/indexed-key/menu.ts";
import { bindItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/handle.ts";
import { SearchComponent } from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";
import {
  ItemLookup,
  layerItemLookup,
} from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { layerLibraryScopeCli } from "@zotlit/plugin-services/obsidian/library-scope/cli.ts";
import { layerLibraryScopeNotices } from "@zotlit/plugin-services/obsidian/library-scope/notices.ts";
import {
  layerLibraryScope,
  LibraryScope,
  scopeChanges,
} from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import {
  layerOldStoreCleanup,
  OldStoreCleanup,
} from "@zotlit/plugin-services/obsidian/managed-binary/old-store-cleanup.ts";
import {
  layerNoteIndex,
  NoteIndex,
} from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import {
  layerUseLedger,
  UseLedger,
} from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import {
  layerZoteroLocalApi,
  ZoteroLocalApi,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { SecretWriteAuthorizationStore } from "@zotlit/plugin-services/obsidian/zotero-local-api/write-authorization.ts";
import { connectLocal } from "@zotlit/plugin-services/obsidian/zotero-writes/local.ts";
import { connectOnline } from "@zotlit/plugin-services/obsidian/zotero-writes/online.ts";
import {
  layerPaperLinks,
  PaperLinks,
} from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";
import { acquireReadLease } from "@zotlit/zotero-reads/client/lease.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { extendFeature, registration, serviceGroup } from "./feature.ts";
import { platformBase } from "./platform-base.ts";
import { zoteroPage } from "./setting-pages/zotero.ts";

export const platform = extendFeature(platformBase, {
  settings: [
    itemLookupSettings,
    serverSettings,
    databaseSettings,
    libraryScopeSettings,
    attachmentSettings,
  ],
  services: [
    serviceGroup("UseLedger", { provides: [UseLedger] }, layerUseLedger),
    serviceGroup(
      "OldStoreCleanup",
      { provides: [OldStoreCleanup] },
      layerOldStoreCleanup,
    ),
    serviceGroup("NoteIndex", { provides: [NoteIndex] }, layerNoteIndex),
    serviceGroup(
      "QueryClients",
      { provides: [QueryClients] },
      layerQueryClients,
    ),
    serviceGroup(
      "ZoteroLocalApi",
      {
        provides: [ZoteroLocalApi],
        requires: [ZoteroPref, ZoteroHttp],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const app = yield* ObsidianApp;
          return layerZoteroLocalApi({
            credentials: new SecretWriteAuthorizationStore({
              secrets: app.secretStorage,
            }),
            confirmGrant: Effect.suspend(() =>
              awaitConfirm(
                {
                  title: m.modal_zotero_editing_confirm_title(),
                  content: m.modal_zotero_editing_confirm_content(),
                  action: m.modal_zotero_editing_confirm_action(),
                  cancel: m.modal_zotero_editing_confirm_cancel(),
                  cta: true,
                },
                app,
              ),
            ),
          });
        }),
      ),
    ),
    serviceGroup(
      "PaperLinks",
      {
        provides: [PaperLinks],
        requires: [HttpClient.HttpClient, LibrarySource, ZoteroLocalApi],
      },
      Layer.unwrap(
        Effect.gen(function* () {
          const source = yield* LibrarySource;
          const api = yield* ZoteroLocalApi;
          return layerPaperLinks(
            source.active === "web-api"
              ? connectOnline(source)
              : connectLocal(api),
          );
        }),
      ),
    ),
    serviceGroup(
      "LibraryScope",
      { provides: [LibraryScope], requires: [ZoteroReads, QueryClients] },
      layerLibraryScope,
    ),
    serviceGroup(
      "AttachmentResolver",
      {
        provides: [AttachmentResolver],
        requires: [QueryClients, ZoteroPref, ZoteroReads, VaultDiskOption],
      },
      layerAttachmentResolver,
    ),
    serviceGroup(
      "ItemLookup",
      {
        provides: [ItemLookup],
        requires: [ZoteroReads, LibraryScope, UseLedger, SearchComponent],
      },
      layerItemLookup,
    ),
  ],
  registrations: [
    registration("DatabaseActions", layerDatabaseActions),
    registration("LibraryScopeCli", layerLibraryScopeCli),
    registration("LibraryScopeNotices", layerLibraryScopeNotices),
  ],
  settingTab: {
    entries: {
      zotero: (ctx) => [zoteroPage(ctx)],
    },
    rebuild: [Effect.map(LibraryScope, (scope) => scopeChanges(scope.changes))],
  },
  handles: ({ bridge, read }) => {
    const zoteroReads = read(ZoteroReads);
    return {
      useLedger: read(UseLedger),
      queryClient: read(QueryClients),
      noteIndex: read(NoteIndex),
      oldStoreCleanup: read(OldStoreCleanup),
      zoteroReads,
      acquireZoteroRead: () => acquireReadLease(zoteroReads, bridge),
      libraryTagNames: libraryTagNamesOf(zoteroReads, bridge),
      attachmentResolver: read(AttachmentResolver),
      zoteroLocalApi: read(ZoteroLocalApi),
      libraryScope: read(LibraryScope),
      itemLookup: bindItemLookup(bridge, read(ItemLookup)),
    };
  },
  onload: ({ plugin }) => {
    addIndexedKeyActions(plugin);
    return { fileMenu: { "indexed-key": indexedKeyFileMenu() } };
  },
});
