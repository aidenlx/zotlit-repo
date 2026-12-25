import type { CliHost } from "#cli-command.ts";
import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";
import { around } from "monkey-around";
import type {
  Command,
  Plugin,
  PluginSettingTab,
  View,
  WorkspaceLeaf,
} from "obsidian";

import { releaseRecentring } from "#open-settings.ts";

export interface PluginHostShape
  extends
    Pick<
      Plugin,
      | "app"
      | "manifest"
      | "registerMarkdownPostProcessor"
      | "registerEditorExtension"
      | "registerHoverLinkSource"
      | "registerObsidianProtocolHandler"
    >,
    CliHost,
    RunningVersion {
  /** On the Scope, so that an interrupted startup removes the commands it added. */
  addCommand(command: Command): Effect.Effect<Command, never, Scope.Scope>;
  /** Calls back before Obsidian loads the view. Answers `false` when the private registry method does not exist. */
  onViewCreated(
    viewTypes: readonly string[],
    created: (leaf: WorkspaceLeaf, view: View) => void,
  ): Effect.Effect<boolean, never, Scope.Scope>;
  /** Removes the tab at Scope close, so that its render cleanup runs while its services are available. */
  addSettingTab<T extends PluginSettingTab>(
    build: (plugin: Plugin) => T,
  ): Effect.Effect<T, never, Scope.Scope>;
  readonly closeSettings: Effect.Effect<void>;
}

/**
 * The version compiled into `main.js`. Read it in place of `manifest.version`:
 * Obsidian Sync can copy a `manifest.json` that names another version.
 */
export interface RunningVersion {
  readonly version: string;
}

export class PluginHost extends Context.Service<PluginHost, PluginHostShape>()(
  "zotlit/obsidian/PluginHost",
) {}

export function makePluginHost(
  plugin: Plugin & CliHost & RunningVersion,
): PluginHostShape {
  return {
    get app() {
      return plugin.app;
    },
    get manifest() {
      return plugin.manifest;
    },
    version: plugin.version,
    registerMarkdownPostProcessor: (postProcessor, sortOrder) =>
      plugin.registerMarkdownPostProcessor(postProcessor, sortOrder),
    registerEditorExtension: (extension) =>
      plugin.registerEditorExtension(extension),
    registerHoverLinkSource: (id, info) =>
      plugin.registerHoverLinkSource(id, info),
    registerObsidianProtocolHandler: (action, handler) =>
      plugin.registerObsidianProtocolHandler(action, handler),
    registerCliCommand: (name, command) =>
      plugin.registerCliCommand(name, command),
    addCommand: Effect.fn("PluginHost.addCommand")(function* (command) {
      // `Plugin.addCommand` prefixes the id in place, and the removal takes the original id.
      const id = command.id;
      return yield* Effect.acquireRelease(
        Effect.sync(() => plugin.addCommand(command)),
        () => Effect.sync(() => plugin.removeCommand(id)),
      );
    }),
    onViewCreated: Effect.fn("PluginHost.onViewCreated")(
      function* (viewTypes, created) {
        const registry = plugin.app.viewRegistry;
        if (typeof registry?.getViewCreatorByType !== "function") return false;
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            around(registry, {
              getViewCreatorByType: (getCreator) => (type) => {
                const creator = getCreator.call(registry, type);
                if (!creator || !viewTypes.includes(type)) return creator;
                return (leaf) => {
                  const view = creator(leaf);
                  created(leaf, view);
                  return view;
                };
              },
            }),
          ),
          (uninstall) => Effect.sync(() => uninstall()),
        );
        return true;
      },
    ),
    addSettingTab: Effect.fn("PluginHost.addSettingTab")((build) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const tab = build(plugin);
          plugin.addSettingTab(tab);
          return tab;
        }),
        (tab) =>
          Effect.sync(() => {
            releaseRecentring();
            plugin.app.setting.removeSettingTab(tab);
          }),
      ),
    ),
    closeSettings: Effect.sync(() => plugin.app.setting.close()),
  };
}

/** Close Settings before a settings row opens a view. */
export const leaveSettingsFor = <A, E, R>(open: Effect.Effect<A, E, R>) =>
  PluginHost.use((host) => host.closeSettings).pipe(Effect.andThen(open));

export function layerPluginHost(
  plugin: Plugin & CliHost & RunningVersion,
): Layer.Layer<PluginHost> {
  return Layer.succeed(PluginHost, makePluginHost(plugin));
}
