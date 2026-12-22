import { Layer } from "effect";
import type {
  App,
  MarkdownPostProcessorContext,
  MarkdownRenderer,
  PluginManifest,
} from "obsidian";
import { Component, Events } from "obsidian";
import TurndownService from "turndown";
import { expect, it, vi } from "vitest";

import { keymapApp } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import {
  featureServices,
  pluginRegistrations,
} from "@zotlit/plugin-shell/obsidian/compose.ts";
import type {
  Feature,
  FeatureContext,
  ShellPluginInstance,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { shellProvided } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { runFeatureHooks } from "@zotlit/plugin-shell/obsidian/runtime.ts";
import {
  newQueryFileText,
  parseQueryFile,
  QUERY_FILE_EXTENSION,
  serializeQueryFile,
} from "@zotlit/query-views/core/query-view/query-file.ts";
import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import { crossOriginFetch } from "@zotlit/web-library/fake-zotero-api";
import { openScenarioApi } from "@zotlit/web-library/fake-zotero-api/scenario";
import { webApiReadsService } from "@zotlit/zotero-reads/__fixtures__/web-api-reads.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { mobileHostBase } from "./__fixtures__/host-base.ts";
import { mobileFeatures } from "./features.ts";
import { mobileHost } from "./host.ts";

vi.mock(import("obsidian"), async (importOriginal) => ({
  ...(await importOriginal()),
  MarkdownRenderer: (
    await import("@zotlit/plugin-kernel/__fixtures__/service-stub.ts")
  ).stubService<typeof MarkdownRenderer>("MarkdownRenderer", {
    render: async (_app, markdown, el) => {
      el.textContent = markdown;
    },
  }),
}));

type BlockHandler = (
  source: string,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext,
) => Promise<unknown> | void;

it("renders the rows of a Query Block in a note from the online library on the Mobile host", async () => {
  await using stack = new AsyncDisposableStack();
  setMockPlatform({ isMacOS: false });
  stack.defer(() => resetMockPlatform());
  const priorTurndown = Object.getOwnPropertyDescriptor(
    globalThis,
    "TurndownService",
  );
  Object.defineProperty(globalThis, "TurndownService", {
    configurable: true,
    value: TurndownService,
  });
  stack.defer(() => {
    if (priorTurndown)
      Object.defineProperty(globalThis, "TurndownService", priorTurndown);
    else Reflect.deleteProperty(globalThis, "TurndownService");
  });
  const scenario = stack.use(openScenarioApi());
  const reads = stack.use(
    webApiReadsService(
      {
        api: scenario.api,
        key: scenario.key,
        fetch: crossOriginFetch((url, init) =>
          scenario.api.handle(
            stubService<Request>("Request", {
              url: url.href,
              method: init.method,
              headers: new Headers(
                Object.entries(init.headers).map(([name, value]) => [
                  name.toLowerCase(),
                  value,
                ]),
              ),
              signal: init.signal,
            }),
          ),
        ),
      },
      { queryJobs: makeQueryJobRunner({ meter: {} }) },
    ),
  );
  const original = new Map<unknown, Feature>();
  const replacedFeatures: readonly Feature[] = mobileFeatures.map((feature) => {
    if (
      !feature.services.some(({ provides }) => provides.includes(ZoteroReads))
    )
      return feature;
    const replaced = {
      ...feature,
      services: feature.services.map((group) =>
        group.provides.includes(ZoteroReads)
          ? { ...group, layer: Layer.succeed(ZoteroReads, reads) }
          : group,
      ),
    };
    original.set(replaced, feature);
    return replaced;
  });
  const features = replacedFeatures as typeof mobileFeatures;
  const host = { ...mobileHost, features };
  const runtime = buildRuntime(
    pluginRegistrations(host).pipe(
      Layer.provideMerge(featureServices(features, mobileHostBase(features))),
    ),
    stack,
  );
  await runtime.context();

  const blocks = new Map<string, BlockHandler>();
  const app = stubService<App>("App", {
    embedRegistry: undefined,
    ...keymapApp(),
    vault: stubService<App["vault"]>("Vault", {
      getFileByPath: () => null,
      adapter: stubService<App["vault"]["adapter"]>("DataAdapter", {}),
    }),
    metadataCache: stubService<App["metadataCache"]>("MetadataCache", {}),
    metadataTypeManager: undefined,
    workspace: Object.assign(new Events() as App["workspace"], {
      onLayoutReady: () => {},
    }),
  });
  const manifest = stubService<PluginManifest>("PluginManifest", {
    id: "zotlit",
    dir: ".obsidian/plugins/zotlit",
  });
  const plugin = stubService<ShellPluginInstance>("ShellPluginInstance", {
    app,
    manifest,
    addCommand: (command) => command,
    addRibbonIcon: () => document.createElement("div"),
    registerEditorSuggest: () => {},
    registerEvent: () => {},
    register: () => {},
    registerDomEvent: () => {},
    registerInterval: (id) => id,
    registerView: () => {},
    registerExtensions: () => {},
    registerMarkdownCodeBlockProcessor: (language, handler) => {
      blocks.set(language, handler as BlockHandler);
      return stubService("MarkdownPostProcessor", {});
    },
  });
  const handles = new Map<unknown, unknown>();
  const context: FeatureContext = {
    plugin,
    app,
    manifest,
    stack,
    runtime,
    bridge: effectBridge(runtime),
    read: (effect) => runtime.runSync(shellProvided(effect)),
    handlesOf: (feature) => handles.get(feature) as never,
  };
  for (const feature of host.features) {
    const value = feature.handles(context);
    for (
      let named: Feature | undefined = original.get(feature) ?? feature;
      named;
      named = named.base
    )
      handles.set(named, value);
    handles.set(feature, value);
  }
  runFeatureHooks(host, context);
  const processor = blocks.get(QUERY_FILE_EXTENSION);
  if (!processor) throw new Error("The Mobile host registers no Query Block");

  const printing = document.body.appendChild(document.createElement("div"));
  printing.className = "print";
  const note = new Component();
  note.load();
  stack.defer(() => note.unload());
  const render = async (source: string) => {
    const el = printing.appendChild(document.createElement("div"));
    await processor(
      source,
      el,
      stubService<MarkdownPostProcessorContext>(
        "MarkdownPostProcessorContext",
        {
          sourcePath: "Reading list.md",
          addChild: (child) => {
            note.addChild(child);
          },
          getSectionInfo: () => null,
        },
      ),
    );
    return el;
  };
  const file = parseQueryFile(
    newQueryFileText({ items: "Items", annotations: "Annotations" }),
  );

  const items = await render(
    serializeQueryFile({ ...file, views: [file.views[0]!] }),
  );
  const annotations = await render(
    serializeQueryFile({ ...file, views: [file.views[1]!] }),
  );

  await expect
    .poll(
      () =>
        [
          ...items.querySelectorAll(
            "[data-query-row], [data-query-key], [data-query-papers-row]",
          ),
        ].map(
          (row) =>
            row.getAttribute("data-query-row") ??
            row.getAttribute("data-query-key") ??
            row.getAttribute("data-query-papers-row"),
        ),
      { timeout: 10_000 },
    )
    .toContain("ART2FULL");
  await expect
    .poll(
      () =>
        [...annotations.querySelectorAll("[data-zotero-annotation-key]")].map(
          (row) => row.getAttribute("data-zotero-annotation-key"),
        ),
      { timeout: 10_000 },
    )
    .toContain("ANN2HGHT");
}, 30_000);
