import { Effect, FileSystem, Layer } from "effect";

import type { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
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

import { onlineLibraryCapabilities } from "./obsidian/online-library.ts";
import { ZoteroReadsWebWorker } from "./obsidian/zotero-reads/web-worker-client.ts";
import {
  layerDesktopReplicaRoot,
  librarySourcePorts,
} from "./services/zotero-reads/library-source.ts";
import { workerClient } from "./services/zotero-reads/worker-client.ts";

export const desktopCapabilities = extendFeature(onlineLibraryCapabilities, {
  services: [
    serviceGroup(
      "ReplicaRoot",
      {
        provides: [ReplicaRoot],
        requires: [
          ZoteroReadsWebWorker,
          ResourcePackPlatform,
          FileSystem.FileSystem,
        ],
      },
      layerDesktopReplicaRoot,
    ),
    serviceGroup(
      "LibrarySource",
      {
        provides: [LibrarySource],
        requires: [
          ResourcePackPlatform,
          Workspace,
          ReplicaRoot,
          ZoteroFileSource,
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
        requires: [ResourcePackPlatform, FileSystem.FileSystem, ZoteroPref],
      },
      Layer.effect(
        ZoteroFileSource,
        Effect.map(
          Effect.context<
            | PluginSettings
            | ZoteroPref
            | ResourcePackPlatform
            | ObsidianEnv
            | Workspace
            | FileSystem.FileSystem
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
