import { Context, Effect, Layer } from "effect";
import type { App } from "obsidian";

import {
  layerHost,
  layerHostApp,
} from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import {
  createObsidianHost,
  PluginStub,
} from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { loadedTextFileView } from "@zotlit/obsidian-kit/live-text.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { layerBuiltGraph } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { hostAppParts } from "./host-app.ts";
import { layerSettings } from "./settings.ts";

import { layerTemplate, Template } from "#obsidian/template/service.ts";

export function createTemplateHost(files: Record<string, string> = {}) {
  const host = createObsidianHost(files);
  const storage = new Map<string, unknown>();
  const hostApp = hostAppParts(host.app);
  const app = stubService<App>("App", {
    vault: hostApp.vault,
    metadataCache: hostApp.metadataCache,
    workspace: hostApp.workspace,
    loadLocalStorage: (key) => storage.get(key) ?? null,
    saveLocalStorage: (key, value) => storage.set(key, value),
    fileManager: stubService<App["fileManager"]>("FileManager", {
      trashFile: async (file) => {
        host.vault.deleteFile(file.path);
        return true;
      },
    }),
  });
  const plugin = new PluginStub(app, {
    __VERSION__: 11,
    "template.folder": "templates",
  });
  return { ...host, app, plugin, storage };
}

export function templateOver(
  host: ReturnType<typeof createTemplateHost>,
  graph: Layer.Layer<GraphBuilt> = layerBuiltGraph,
) {
  return layerTemplate.pipe(
    Layer.provide(Layer.mergeAll(layerHostApp(host.app), graph)),
    Layer.provideMerge(layerSettings(host.plugin)),
  );
}

export const templateOf = Effect.fnUntraced(function* (
  host: ReturnType<typeof createTemplateHost>,
) {
  const context = yield* Layer.build(templateOver(host));
  const template = Context.get(context, Template);
  yield* template.compiled;
  return template;
});

export function templateSettings(settings: PluginSettings["Service"]) {
  return Layer.succeed(PluginSettings, settings);
}

export async function buildTemplate(
  options: { app: App; settings: PluginSettings["Service"] },
  context = Context.empty(),
) {
  await using stack = new AsyncDisposableStack();
  const runtime = buildRuntime(
    layerTemplate.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ObsidianApp, options.app),
          layerHost({
            vault: options.app.vault,
            fileManager: options.app.fileManager,
          }),
          Layer.mock(Workspace, {
            loadedTextView: (file) =>
              Effect.sync(() => loadedTextFileView(options.app, file)),
          }),
          layerBuiltGraph,
        ),
      ),
      Layer.provide(templateSettings(options.settings)),
      Layer.provideMerge(Layer.succeedContext(context)),
    ),
    stack,
  );
  await runtime.context();
  await runtime.runPromise(Template.use((template) => template.compiled));
  const service = Object.assign(runtime.runSync(Template), {
    bridge: effectBridge(runtime),
    runtime,
    templateService: runtime.runSync(Template),
  });
  const lifetime = stack.move();
  return Object.assign(service, {
    [Symbol.asyncDispose]: () => lifetime.disposeAsync(),
  });
}
