import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
// @vitest-environment happy-dom
import type { App, PluginManifest } from "obsidian";
import { Events } from "obsidian";

import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { CitationIndex } from "@zotlit/citations/obsidian/citation-index/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import {
  featureServices,
  pluginRegistrations,
  serviceOrder,
} from "@zotlit/plugin-shell/obsidian/compose.ts";
import type {
  FeatureContext,
  ShellPluginInstance,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { runFeatureHooks } from "@zotlit/plugin-shell/obsidian/runtime.ts";

import { mobileHostBase } from "./__fixtures__/host-base.ts";
import { mobileFeatures } from "./features.ts";
import { mobileHost } from "./host.ts";

const base = mobileHostBase(mobileFeatures);

it("orders a Node-free host's services after the library reads they use", () => {
  const order = serviceOrder(mobileFeatures);
  const reads = order.indexOf("ZoteroReads");
  expect(reads).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("AnnotationRepository")).toBeGreaterThan(reads);
});

it("orders the PDF annotation editor after the vault-on-disk stand-in", () => {
  const order = serviceOrder(mobileFeatures);
  const standIn = order.indexOf("VaultDisk");
  expect(standIn).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("PdfAnnotationEditor")).toBeGreaterThan(standIn);
});

it.effect(
  "builds a Node-free host from the platform, every feature's Obsidian value and the Mobile stand-ins",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(featureServices(mobileFeatures, base));
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
      expect(context.mapUnsafe.has(CitationIndex.key)).toBe(true);
      expect(context.mapUnsafe.has(Template.key)).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "starts the commands, views, protocol handlers and setting tab of the Mobile host on its services",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        pluginRegistrations(mobileHost).pipe(
          Layer.provideMerge(featureServices(mobileFeatures, base)),
        ),
      );
      expect(context.mapUnsafe.has(ViewRegistry.key)).toBe(true);
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
    }).pipe(Effect.scoped),
);

it("runs the features' handles and start-up hooks of the Mobile host on its started graph", async () => {
  await using stack = new AsyncDisposableStack();
  const runtime = buildRuntime(
    pluginRegistrations(mobileHost).pipe(
      Layer.provideMerge(featureServices(mobileFeatures, base)),
    ),
    stack,
  );
  await runtime.context();
  const bridge = effectBridge(runtime);
  const handles = new Map<unknown, unknown>();
  const commands: string[] = [];
  const app = stubService<App>("App", {
    workspace: Object.assign(new Events(), {
      onLayoutReady: (callback: () => void) => callback(),
      layoutReady: true,
    }) as unknown as App["workspace"],
  });
  const plugin = stubService<ShellPluginInstance>("ShellPluginInstance", {
    app,
    addCommand: (command) => {
      commands.push(command.id);
      return command;
    },
    registerEvent: () => {},
    register: () => {},
    registerDomEvent: () => {},
    registerInterval: (id) => id,
  });
  const context: FeatureContext = {
    plugin,
    app,
    manifest: stubService<PluginManifest>("PluginManifest", { id: "zotlit" }),
    stack,
    runtime,
    bridge,
    read: (effect) => runtime.runSync(effect),
    handlesOf: (feature) => handles.get(feature) as never,
  };
  for (const feature of mobileHost.features)
    handles.set(feature, feature.handles(context));
  const menus = runFeatureHooks(mobileHost, context);
  expect(commands.length).toBeGreaterThan(0);
  expect(menus.fileMenu).toHaveLength(mobileHost.fileMenu.length);
});
