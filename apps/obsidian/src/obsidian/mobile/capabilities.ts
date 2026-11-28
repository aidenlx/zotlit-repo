import { Effect, Layer } from "effect";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import {
  layerWebLibrarySource,
  LibrarySource,
  ReplicaRoot,
} from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import {
  extendFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import { mobileLibrarySourcePorts } from "./library-source.ts";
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
        requires: [ZoteroReadsWebWorker, ResourcePackPlatform],
      },
      layerWebReplicaRoot,
    ),
    serviceGroup(
      "LibrarySource",
      {
        provides: [LibrarySource],
        requires: [ResourcePackPlatform, Workspace, ReplicaRoot],
      },
      Layer.unwrap(
        Effect.map(mobileLibrarySourcePorts, (ports) =>
          layerWebLibrarySource(ports),
        ),
      ),
    ),
    ...mobileStandIns,
  ],
});
