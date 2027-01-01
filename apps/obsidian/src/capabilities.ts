import { Duration, Effect, FileSystem, Layer } from "effect";
import { HttpClient } from "effect/http";
import citationEngineWorker from "virtual:citation-engine-worker";
import pandocFilter from "virtual:pandoc-filter";
import pdfOutlineWorker from "virtual:pdf-outline-worker";

import { PdfOutliner } from "@zotlit/annotations/desktop/pdf-text/outliner.ts";
import {
  layerPandocFilter,
  PandocFilter,
} from "@zotlit/citations/desktop/pandoc/filter-source.ts";
import {
  CitationEngine,
  layerCitationEngine,
} from "@zotlit/citations/obsidian/citation-engine/service.ts";
import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { NativeAddon } from "@zotlit/plugin-services/desktop/native-addon/service.ts";
import { SearchTokenizer } from "@zotlit/plugin-services/desktop/search-tokenizer/service.ts";
import {
  layerLibrarySource,
  LibrarySource,
  ReplicaRoot,
  ZoteroFileSource,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  extendFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import { fileSources } from "./obsidian/file-sync.ts";
import { onlineLibraryCapabilities } from "./obsidian/online-library.ts";
import { ZoteroReadsWebWorker } from "./obsidian/zotero-reads/web-worker-client.ts";
import { layerPdfOutliner } from "./services/pdf-outline/outliner.ts";
import {
  layerDesktopReplicaRoot,
  librarySourcePorts,
} from "./services/zotero-reads/library-source.ts";
import { workerClient } from "./services/zotero-reads/worker-client.ts";

const online = onlineLibraryCapabilities(
  fileSources({ fileAddressClient: (client) => client, probeStreaming: true }),
);

export const desktopCapabilities = extendFeature(online, {
  services: [
    serviceGroup(
      "PdfOutliner",
      { provides: [PdfOutliner], requires: [ResourcePackPlatform] },
      layerPdfOutliner(pdfOutlineWorker),
    ),
    serviceGroup(
      "CitationEngine",
      { provides: [CitationEngine], requires: [ResourcePackPlatform] },
      layerCitationEngine(citationEngineWorker, {
        idleTimeToLive: Duration.infinity,
      }),
    ),
    serviceGroup(
      "PandocFilter",
      { provides: [PandocFilter], requires: [ResourcePackPlatform] },
      layerPandocFilter(pandocFilter),
    ),
    serviceGroup(
      "ReplicaRoot",
      {
        provides: [ReplicaRoot],
        requires: [
          ZoteroReadsWebWorker,
          ResourcePackPlatform,
          FileSystem.FileSystem,
          SearchTokenizer,
          HttpClient.HttpClient,
        ],
      },
      layerDesktopReplicaRoot,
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
          ZoteroFileSource,
          HttpClient.HttpClient,
        ],
      },
      Layer.unwrap(
        Effect.map(librarySourcePorts, (ports) => layerLibrarySource(ports)),
      ),
    ),
    serviceGroup(
      "ZoteroFileSource",
      {
        provides: [ZoteroFileSource],
        requires: [
          ResourcePackPlatform,
          FileSystem.FileSystem,
          ZoteroPref,
          SearchTokenizer,
          NativeAddon,
        ],
      },
      Layer.effect(
        ZoteroFileSource,
        Effect.map(
          Effect.context<
            | DeviceStorage
            | Notifier
            | PluginHost
            | PluginSettings
            | ZoteroPref
            | ResourcePackPlatform
            | ObsidianEnv
            | Workspace
            | FileSystem.FileSystem
            | SearchTokenizer
            | NativeAddon
            | GraphBuilt
          >(),
          (context) =>
            ZoteroFileSource.of({
              reads: Effect.provide(workerClient(), context).pipe(
                Effect.withSpan("ZoteroFileSource.reads"),
              ),
            }),
        ),
      ),
    ),
  ],
});
