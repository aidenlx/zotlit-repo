import { Effect, FileSystem, Layer, Option, Stream } from "effect";
import type { Context } from "effect";

import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import { layerTestVaultDisk } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault-disk.ts";
import {
  VaultDisk,
  VaultDiskOption,
} from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { catalog } from "@zotlit/plugin-messages/catalog.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import {
  layerSearchComponentInEngine,
  SearchComponent,
} from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import {
  defineHost,
  settingsDefinitionOf,
} from "@zotlit/plugin-shell/obsidian/compose.ts";
import { defineFeature, serviceGroup } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { platform } from "@zotlit/plugin-shell/obsidian/platform.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { annotations } from "#desktop/feature.ts";

import { PdfTargetReader } from "#obsidian/attachment-open/open-target.ts";
import { AnnotationNoteActions } from "#obsidian/annot-view/note-actions.ts";
import { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";

const LOADING: ZoteroPrefSnapshot = {
  state: "loading",
  prefs: new Map(),
  resolvedProfileDir: null,
  profileDirOverride: null,
  dataDirOverride: null,
  dataDir: "/fixture/zotero",
  databasePath: "/fixture/zotero/zotero.sqlite",
  sourceId: null,
  acceptedSourceIds: [],
  baseAttachmentPath: null,
  httpPort: null,
};

const stub = <I, S extends object>(
  tag: Context.Key<I, S>,
  members: Partial<S> = {},
) =>
  serviceGroup(
    `stub ${tag.key}`,
    { provides: [tag] },
    Layer.succeed(tag, stubService<S>(tag.key, members)),
  );

export const readerCapabilities = defineFeature({
  name: "reader capabilities",
  services: [
    stub(ZoteroReads, {
      events: Stream.never,
      changes: Stream.never,
      reads: stubService("ZoteroReadsApi", {}),
    }),
    stub(FileSystem.FileSystem),
    serviceGroup(
      "stub VaultDisk",
      { provides: [VaultDisk, VaultDiskOption] },
      layerTestVaultDisk({ basePath: "/vault" }),
    ),
    stub(ZoteroPref, {
      current: Effect.succeed(LOADING),
      changes: Stream.never,
    }),
    stub(ZoteroHttp),
    stub(LibrarySource, { active: "file", viewChanges: Stream.never }),
    serviceGroup(
      "stub SearchComponent",
      { provides: [SearchComponent] },
      layerSearchComponentInEngine,
    ),
    stub(LocalServer, {
      available: Effect.succeed(false),
      availableChanges: Stream.never,
      effectivePort: Effect.succeed(null),
      effectivePortChanges: Stream.never,
      readerTarget: Effect.succeed(null),
      readerTargetChanges: Stream.never,
      readerClosed: Effect.succeed(true),
      readerClosedChanges: Stream.never,
      updateManyRequests: Stream.never,
      importNotesRequests: Stream.never,
    }),
    stub(AnnotationNoteActions),
    stub(AnnotationViewReveal, {
      cardShown: () => false,
      revealAnnotation: () => {},
    }),
    stub(PdfTargetReader),
    stub(ShowInLibrary),
    serviceGroup(
      "empty AccountEntry",
      { provides: [AccountEntry] },
      Layer.succeed(AccountEntry, Option.none()),
    ),
  ],
});

export const readerFeatures = [
  platform,
  readerCapabilities,
  annotations,
] as const;

export const readerHost = defineHost({
  features: readerFeatures,
  settings: { definition: settingsDefinitionOf(readerFeatures) },
  languagePack: {
    catalog,
    runtime,
    namespace: "zotlit",
    repository: RELEASE_REPOSITORY,
  },
  settingTab: { top: [], pages: ["reader"] },
  fileMenu: ["attachment-open", "annotation-history"],
  folderMenu: [],
});
