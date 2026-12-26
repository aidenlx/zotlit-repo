import { Layer } from "effect";
import type { Plugin } from "obsidian";

import type { CliHost } from "@zotlit/obsidian-kit/cli-command.ts";
import { layerNotifier, Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import {
  DeviceStorage,
  layerDeviceStorage,
} from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import {
  layerObsidianEnv,
  ObsidianEnv,
} from "@zotlit/obsidian-kit/obsidian-env.ts";
import {
  FileManager,
  layerFileManager,
} from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import {
  layerMetadataCache,
  MetadataCache,
} from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import {
  layerVault,
  Vault,
  vaultTextWriter,
} from "@zotlit/obsidian-kit/obsidian-vault.ts";
import {
  layerWorkspace,
  Workspace,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { RunningVersion } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  layerPluginHost,
  PluginHost,
} from "@zotlit/obsidian-kit/plugin-host.ts";
import { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import type { RequiredPackName } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { layerLanguagePack } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import type { LanguagePacks } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import {
  layerLogging,
  layerLogOutput,
} from "@zotlit/plugin-services/obsidian/log/service.ts";
import {
  layerResourcePackPlatform,
  ResourcePackPlatform,
} from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import {
  layerPluginSettings,
  PluginSettings,
} from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { PluginSettingsOptions } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import type { PackProblem } from "./pack-gate-state.ts";
import { layerPackGate, PackGate } from "./pack-gate.ts";

import { startingAs } from "#core/startup-failure.ts";

export type ShellBase =
  | PluginSettings
  | ObsidianApp
  | Notifier
  | ObsidianEnv
  | DeviceStorage
  | MetadataCache
  | FileManager
  | Workspace
  | Vault
  | PluginHost
  | ResourcePackPlatform
  | PackGate
  | GraphBuilt;

export const shellBaseKeys: ReadonlySet<string> = new Set(
  [
    PluginSettings,
    ObsidianApp,
    Notifier,
    ObsidianEnv,
    DeviceStorage,
    MetadataCache,
    FileManager,
    Workspace,
    Vault,
    PluginHost,
    ResourcePackPlatform,
    PackGate,
    GraphBuilt,
  ].map((tag) => tag.key),
);

export function layerShellBase(
  plugin: Plugin & CliHost & RunningVersion,
  options: {
    readonly settings: PluginSettingsOptions;
    readonly languagePacks: LanguagePacks;
    readonly built: Layer.Layer<GraphBuilt>;
    readonly requiredPack: RequiredPackName;
    readonly packProblem: PackProblem | null;
  },
): Layer.Layer<ShellBase> {
  const fileManager = layerFileManager.pipe(Layer.provide(layerVault));
  const obsidian = Layer.mergeAll(
    layerObsidianEnv,
    layerDeviceStorage,
    layerMetadataCache,
    fileManager,
    layerWorkspace,
    layerVault,
    layerPluginHost(plugin),
    options.built,
  ).pipe(Layer.provideMerge(Layer.succeed(ObsidianApp, plugin.app)));
  // Settings acquire before logging, so that logging starts at the stored level.
  // Logging acquires before the rest, so that each service start is recorded.
  // The Notifier acquires first, so that settings can tell of a failed save.
  // The language comes last, so that each feature, which stands on this base, renders in it.
  return layerPackGate(plugin, {
    requiredPack: options.requiredPack,
    closedBy: options.packProblem,
  }).pipe(
    startingAs("PackGate"),
    Layer.provideMerge(
      layerLanguagePack(options.languagePacks).pipe(startingAs("LanguagePack")),
    ),
    Layer.provideMerge(
      layerResourcePackPlatform(options.requiredPack).pipe(
        startingAs("ResourcePackPlatform"),
      ),
    ),
    Layer.provideMerge(obsidian),
    Layer.provideMerge(
      layerLogging.pipe(
        Layer.provide(
          layerLogOutput(plugin.manifest.dir, vaultTextWriter(plugin.app)),
        ),
        startingAs("Logging"),
      ),
    ),
    Layer.provideMerge(
      layerPluginSettings(plugin, options.settings).pipe(
        startingAs("PluginSettings"),
      ),
    ),
    Layer.provideMerge(layerNotifier),
  );
}
