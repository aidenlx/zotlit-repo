import { Context, Effect, FileSystem, Layer, Option, Stream } from "effect";
import { vi } from "vitest";

import { Account } from "@zotlit/account/core/account.ts";
import { AccountState } from "@zotlit/account/core/state.ts";
import { SignInSurface } from "@zotlit/account/obsidian/sign-in-surface.ts";
import { layerNoExcerpts } from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import { CapabilityNotices } from "@zotlit/annotations/obsidian/annotation-repository/notices.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { ExcerptDisplays } from "@zotlit/annotations/obsidian/excerpt-image/display.ts";
import { ExcerptImageService } from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { PdfTextSync } from "@zotlit/annotations/obsidian/pdf-text/cloud-sync.ts";
import { PdfTextReading } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { PandocFilter } from "@zotlit/citations/desktop/pandoc/filter-source.ts";
import { CitationIndex } from "@zotlit/citations/obsidian/citation-index/service.ts";
import { CitationPopover } from "@zotlit/citations/obsidian/citation-popover/service.ts";
import { PandocEngine } from "@zotlit/citations/obsidian/pandoc/service.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { Release } from "@zotlit/library-view/obsidian/release/service.ts";
import { templatesReady } from "@zotlit/notes/__fixtures__/compiled-templates.ts";
import { profilesReady } from "@zotlit/notes/__fixtures__/profile/registry.ts";
import { LinkNotes } from "@zotlit/notes/desktop/link-notes/service.ts";
import { NoteFeature } from "@zotlit/notes/obsidian/note-feature/service.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { TemplateWorkbenchLauncher } from "@zotlit/notes/obsidian/template/workbench-launcher.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { settingTabHarness } from "@zotlit/plugin-services/__fixtures__/setting-tab-harness.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { ProxySetting } from "@zotlit/plugin-services/desktop/proxy/service.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import { AttachmentImport } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { LibrarySourceView } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { PackGate } from "@zotlit/plugin-shell/obsidian/pack-gate.ts";
import { LocalMcp } from "@zotlit/query-views/desktop/mcp/service.ts";
import { Customize } from "@zotlit/template-workbench/desktop/view/customize.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";

const FILE_SOURCE_VIEW: LibrarySourceView = {
  selected: "file",
  status: { kind: "file-source" },
  actions: { syncNow: false, stopSync: false, replace: null, remove: true },
};

export const unimplementedTabServices = Layer.mergeAll(
  Layer.mock(PluginSettings)({}),
  Layer.mock(Profile)({}),
  Layer.mock(Template)({}),
  Layer.mock(ZoteroPref)({}),
  Layer.mock(ZoteroReads)({
    current: Effect.succeed(
      stubService<ZoteroReadsState>("ZoteroReadsState", { error: null }),
    ),
    reads: stubService<ZoteroReadsApi>("ZoteroReads.reads", {}),
  }),
  Layer.mock(LibraryScope)({}),
  Layer.mock(PandocFilter)({}),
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
    kinds: ["file", "web-api"],
    reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
    view: Effect.succeed(FILE_SOURCE_VIEW),
    viewChanges: Stream.make(FILE_SOURCE_VIEW),
    otherData: Effect.succeed({ kind: "unread" }),
    otherDataChanges: Stream.make({ kind: "unread" }),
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
  Layer.mock(LocalMcp)({
    state: Effect.succeed({ kind: "off" }),
    changes: Stream.empty,
  }),
  Layer.mock(Account)({
    state: Effect.succeed(
      AccountState.SignedOut({ notice: "none", revocationPending: false }),
    ),
    changes: Stream.empty,
    api: stubService<Account["Service"]["api"]>("Account.api", {}),
  }),
  Layer.mock(SignInSurface)({}),
  Layer.mock(Release)({ version: "0.0.0" }),
  Layer.mock(AnnotationRepository)({}),
  Layer.mock(ZoteroLocalApi)({}),
  Layer.mock(CapabilityNotices)({}),
  Layer.mock(ReaderConnection)({}),
  Layer.mock(PdfTextReading)({}),
  Layer.mock(PdfTextSync)({}),
  Layer.succeed(ObsidianApp, stubService<ObsidianApp["Service"]>("App", {})),
  Layer.mock(CitationIndex)({}),
  Layer.succeed(CitationPopover, Option.none()),
  Layer.mock(PandocEngine)({}),
  Layer.mock(ItemLookup)({}),
  Layer.mock(PackGate)({}),
  Layer.mock(SearchTokenizer)({}),
  Layer.mock(ProxySetting)({}),
  Layer.mock(AttachmentImport)({}),
  layerNoExcerpts,
  Layer.mock(Customize)({}),
  Layer.mock(TemplateWorkbenchLauncher)({}),
  Layer.succeed(
    ExcerptImageService,
    stubService<ExcerptImageService["Service"]>("ExcerptImages", {}),
  ),
  Layer.succeed(
    ExcerptDisplays,
    stubService<ExcerptDisplays["Service"]>("ExcerptDisplays", {}),
  ),
  Layer.mock(NoteFeature)({}),
  Layer.mock(LinkNotes)({}),
  Layer.mock(NoteIndex)({}),
  Layer.mock(Vault)({}),
  Layer.mock(VaultDisk)({ basePath: "/vault" }),
  Layer.mock(Workspace)({}),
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

const inertElement: () => unknown = new Proxy(() => {}, {
  get: () => inertElement,
  set: () => true,
  apply: () => inertElement,
});

export function stubInertElementFactories(): () => void {
  for (const name of [
    "createFragment",
    "createEl",
    "createDiv",
    "createSpan",
  ] as const)
    vi.stubGlobal(name, () => inertElement);
  return () => vi.unstubAllGlobals();
}

export const { scopedSettingTab, rebuildingSettingTab, testSettingTab } =
  settingTabHarness(unimplementedTabServices);

export function profileRowServices(
  overrides: {
    profile?: Partial<Profile["Service"]>;
    template?: Partial<Template["Service"]>;
    vault?: Partial<Vault["Service"]>;
  } = {},
) {
  return Context.make(
    Profile,
    stubService<Profile["Service"]>("Profile", {
      ...profilesReady(),
      ...overrides.profile,
    }),
  ).pipe(
    Context.add(
      Template,
      stubService<Template["Service"]>("Template", {
        ...templatesReady(),
        ...overrides.template,
      }),
    ),
    Context.add(
      Vault,
      stubService<Vault["Service"]>("Vault", {
        getFileByPath: () => Effect.succeed(null),
        ...overrides.vault,
      }),
    ),
  );
}
