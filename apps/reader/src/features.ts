import type { Layer } from "effect";
import { FileSystem } from "effect";

import { layerBrowserDownload } from "@zotlit/host-files/obsidian/download.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { layerVaultFileSystem } from "@zotlit/obsidian-kit/vault-file-system.ts";
import {
  defineFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { platformBase } from "@zotlit/plugin-shell/obsidian/platform-base.ts";
import { reader } from "@zotlit/reader-feature/obsidian/feature.ts";

type HostFilesLayer = Layer.Layer<HostFiles, never, PluginHost>;

const files = (layerHostFiles: HostFilesLayer) =>
  defineFeature({
    name: "files",
    services: [
      serviceGroup(
        "FileSystem",
        { provides: [FileSystem.FileSystem] },
        layerVaultFileSystem,
      ),
      serviceGroup("HostFiles", { provides: [HostFiles] }, layerHostFiles),
    ],
  });

export const featuresWith = (layerHostFiles: HostFilesLayer) =>
  [platformBase, files(layerHostFiles), reader] as const;

export const features = featuresWith(layerBrowserDownload);
