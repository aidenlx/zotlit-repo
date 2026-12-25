import { Context, Effect, Layer } from "effect";
import type { Scope } from "effect";
import { TFile, TFolder } from "obsidian";
import type { App, Events } from "obsidian";
import { vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import type { HydrationOrigin } from "@zotlit/plugin-services/core/settings/classify.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { SettingsPatch } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { V1_TEMPLATE_FOLDER } from "#obsidian/release/constants.ts";
import { layerRelease, Release } from "#obsidian/release/service.ts";

export interface ReleaseAppFixture {
  readonly app: App;
  layoutReady(): void;
}

type EventSource = Pick<Events, "on" | "offref">;
type EventCallback = (...args: never[]) => unknown;

export function obsidianEventMethods(source: EventSource) {
  return {
    on: (name: string, callback: EventCallback) =>
      source.on(name, (...args: unknown[]) =>
        Reflect.apply(callback, undefined, args),
      ),
    offref: (ref: Parameters<EventSource["offref"]>[0]) => source.offref(ref),
  };
}

export function releaseApp(
  templateFiles: readonly string[],
  folderPath: string = V1_TEMPLATE_FOLDER,
): ReleaseAppFixture {
  const folder = new TFolder();
  folder.children = templateFiles.map((name) => {
    const file = new TFile();
    file.name = name;
    return file;
  });
  const workspace = new MemoryWorkspace();
  const vault = MemoryVault.with({
    getFolderByPath: (path: string) => (path === folderPath ? folder : null),
  });
  const app = stubService<App>("App", {
    workspace: stubService<App["workspace"]>("Workspace", {
      ...obsidianEventMethods(workspace),
      onLayoutReady: (callback) => workspace.onLayoutReady(callback),
      getActiveFile: () => workspace.getActiveFile(),
      getActiveViewOfType: (type) => workspace.getActiveViewOfType(type),
    }),
    internalPlugins: stubService<App["internalPlugins"]>("InternalPlugins", {
      getEnabledPluginById: () => null,
    }),
    vault: stubService<App["vault"]>("Vault", {
      ...obsidianEventMethods(vault),
      read: (file) => vault.read(file),
      cachedRead: (file) => vault.cachedRead(file),
      process: (file, fn, options) => vault.process(file, fn, options),
      create: (path, data, options) => vault.create(path, data, options),
      trash: (file, system) => vault.trash(file, system),
      getFileByPath: (path) => vault.getFileByPath(path),
      getFolderByPath: (path) => vault.getFolderByPath(path),
      getAbstractFileByPath: (path) => vault.getAbstractFileByPath(path),
    }),
  });
  return {
    app,
    layoutReady: () => workspace.layoutReady(),
  };
}

export type ReleaseFixtureOptions = {
  readonly app: App;
  readonly layoutReady: () => void;
  readonly current: () => Readonly<Settings>;
  readonly origin?: HydrationOrigin | null;
  readonly update?: (patch: SettingsPatch) => void;
  readonly graph?: Layer.Layer<GraphBuilt>;
} & (
  | {
      readonly version?: string;
      readonly openFirstScreen?: () => void | Promise<void>;
      readonly release?: undefined;
    }
  | {
      readonly release: Layer.Layer<
        Release,
        never,
        | ObsidianApp
        | Vault
        | Workspace
        | Notifier
        | PluginSettings
        | PluginHost
        | GraphBuilt
      >;
      readonly host: Layer.Layer<PluginHost>;
    }
);

export interface ReleaseFixture {
  readonly release: Release["Service"];
  readonly update: ReturnType<typeof vi.fn>;
  readonly layoutReady: () => void;
}

export function releaseOf(
  options: ReleaseFixtureOptions,
): Effect.Effect<ReleaseFixture, never, Scope.Scope> {
  const { layer, update } = releaseLayer(options);
  return Effect.map(Layer.build(layer), (context) => ({
    release: Context.get(context, Release),
    update,
    layoutReady: options.layoutReady,
  }));
}

export async function buildRelease(options: ReleaseFixtureOptions): Promise<
  ReleaseFixture &
    AsyncDisposable & {
      readonly bridge: EffectBridge;
    }
> {
  await using stack = new AsyncDisposableStack();
  const { layer, update } = releaseLayer(options);
  const runtime = buildRuntime(layer, stack);
  await runtime.context();
  const fixture = {
    release: runtime.runSync(Release),
    update,
    layoutReady: options.layoutReady,
    bridge: effectBridge(runtime),
  };
  const lifetime = stack.move();
  return Object.assign(fixture, {
    [Symbol.asyncDispose]: () => lifetime.disposeAsync(),
  });
}

function releaseLayer(options: ReleaseFixtureOptions) {
  const update = vi.fn((patch: SettingsPatch) => {
    options.update?.(patch);
    return options.current();
  });
  const settings = stubService<PluginSettings["Service"]>("PluginSettings", {
    current: Effect.sync(options.current),
    hydrationOrigin: Effect.sync(() => options.origin ?? null),
    update: (patchOrUpdater) =>
      Effect.sync(() => {
        const patch =
          typeof patchOrUpdater === "function"
            ? patchOrUpdater(options.current())
            : patchOrUpdater;
        return update(patch);
      }),
  });
  const [release, host] =
    options.release === undefined
      ? [
          layerRelease({
            version: options.version ?? "2.0.0",
            openFirstScreen: options.openFirstScreen,
          }),
          testPluginHost({ app: options.app }).layer,
        ]
      : [options.release, options.host];
  const layer = release.pipe(
    Layer.provide(
      Layer.mergeAll(
        host,
        Layer.succeed(ObsidianApp, options.app),
        layerVaultFrom(options.app.vault),
        layerWorkspaceFrom(options.app.workspace),
        testNotifier().layer,
        Layer.succeed(PluginSettings, settings),
        options.graph ?? layerBuiltGraph,
      ),
    ),
  );
  return { layer, update };
}
