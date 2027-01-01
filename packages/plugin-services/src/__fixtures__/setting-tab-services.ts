import { Effect, FileSystem, Layer, Option, Stream } from "effect";

import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { LocalServer } from "#core/local-server/service.ts";
import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { AttachmentImport } from "#obsidian/attachment-import/tag.ts";
import { ProxySetting } from "#desktop/proxy/service.ts";
import { SearchTokenizer } from "#desktop/search-tokenizer/service.ts";
import { LibraryScope } from "#obsidian/library-scope/service.ts";
import { LibrarySource } from "#obsidian/library-source/service.ts";
import type { LibrarySourceView } from "#obsidian/library-source/service.ts";
import { UnsentLibrary } from "#obsidian/library-source/unsent-library.ts";
import { NoteIndex } from "#obsidian/note-index/service.ts";
import { ItemLookup } from "#obsidian/item-lookup/service.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

const FILE_SOURCE_VIEW: LibrarySourceView = {
  selected: "file",
  status: { kind: "file-source" },
  actions: { syncNow: false, stopSync: false, replace: null, remove: true },
};

export const unimplementedPlatformTabServices = Layer.mergeAll(
  Layer.mock(PluginSettings)({}),
  Layer.mock(ZoteroPref)({}),
  Layer.mock(ZoteroReads)({
    reads: stubService<ZoteroReadsApi>("ZoteroReads.reads", {}),
  }),
  Layer.mock(LibraryScope)({}),
  Layer.succeed(AccountEntry, AccountEntry.of(Option.none())),
  Layer.succeed(
    UnsentLibrary,
    UnsentLibrary.of({
      changes: Stream.never,
      open: () => Effect.void,
      editAccessRequests: Stream.never,
      otherDataOpen: Stream.never,
      discard: () => Effect.void,
      left: Effect.succeed({ count: 0, remove: Effect.void }),
    }),
  ),
  Layer.mock(LibrarySource)({
    active: "file",
    reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
        kinds: ["file", "web-api"],
    view: Effect.succeed(FILE_SOURCE_VIEW),
    viewChanges: Stream.make(FILE_SOURCE_VIEW),
    language: Effect.succeed({
      setting: "auto",
      automatic: "en-US",
      effective: "en-US",
    }),
  }),
  Layer.succeed(
    ObsidianEnv,
    stubService<ObsidianEnv["Service"]>("ObsidianEnv", { language: "en" }),
  ),
  Layer.mock(LocalServer)({}),
  Layer.mock(ItemLookup)({}),
  Layer.mock(SearchTokenizer)({}),
  Layer.mock(ProxySetting)({}),
  Layer.mock(AttachmentImport)({}),
  Layer.mock(NoteIndex)({}),
  Layer.mock(Vault)({}),
  Layer.mock(VaultDisk)({ basePath: "/vault" }),
  Layer.mock(Workspace)({ onZotLitMenu: () => Effect.void }),
  Layer.mock(FileManager)({}),
  Layer.mock(MetadataCache)({}),
  Layer.mock(HostFiles)({}),
  Layer.succeed(
    PluginHost,
    stubService<PluginHost["Service"]>("PluginHost", {}),
  ),
  Layer.succeed(
    FileSystem.FileSystem,
    stubService<FileSystem.FileSystem>("FileSystem", {}),
  ),
);
