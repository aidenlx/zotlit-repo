import { Context, Effect, Layer, Stream } from "effect";
import type { Plugin } from "obsidian";

import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import type { SubscriptionRuntime } from "@zotlit/plugin-kernel/effect-stream.ts";

import { layerPluginDataOf } from "#__fixtures__/plugin-data.ts";
import type { Settings } from "#core/settings/schema.ts";
import {
  layerPluginSettingsOf,
  PluginSettings,
} from "#obsidian/settings/service.ts";
import type { PluginSettingsOptions } from "#obsidian/settings/service.ts";

export type SettingsFixtureOptions = PluginSettingsOptions & {
  plugin: Pick<Plugin, "loadData" | "saveData">;
};

/** The settings over a `loadData` and `saveData` pair, in place of data.json. */
export function layerTestSettings(
  plugin: Pick<Plugin, "loadData" | "saveData"> & Partial<Pick<Plugin, "app">>,
  options: PluginSettingsOptions,
): Layer.Layer<PluginSettings> {
  return layerPluginSettingsOf({
    ...options,
    handoff: options.handoff ?? plugin.app,
  }).pipe(Layer.provide(layerPluginDataOf(plugin)));
}

export const settingsOf = Effect.fnUntraced(function* ({
  plugin,
  ...options
}: SettingsFixtureOptions) {
  const context = yield* Layer.build(layerTestSettings(plugin, options));
  return Context.get(
    context,
    PluginSettings,
  );
});

export function applySettings(
  settings: Pick<PluginSettings["Service"], "update">,
  bridge: Pick<EffectBridge, "runSync">,
  overrides: Partial<Settings>,
): void {
  if (Object.keys(overrides).length > 0)
    bridge.runSync(settings.update(overrides));
}

export const settingsRuntimeOf = Effect.fnUntraced(function* (
  options: SettingsFixtureOptions,
) {
  const context = yield* Effect.context<never>();
  const handle = yield* Effect.acquireRelease(
    Effect.promise(() => openSettings(options, context)),
    (handle) => Effect.promise(() => handle.close()),
  );
  return handle;
});

export type SettingsFixture = PluginSettings["Service"] &
  AsyncDisposable & {
    readonly bridge: EffectBridge;
    readonly runtime: SubscriptionRuntime;
  };

export async function buildSettings(
  options: SettingsFixtureOptions,
): Promise<SettingsFixture> {
  const { settings, bridge, close, runtime } = await openSettings(options);
  return Object.assign(settings, {
    bridge,
    runtime,
    [Symbol.asyncDispose]: close,
  });
}

async function openSettings(
  { plugin, ...options }: SettingsFixtureOptions,
  context = Context.empty(),
) {
  await using stack = new AsyncDisposableStack();
  const layer = layerTestSettings(plugin, options).pipe(
    Layer.provideMerge(Layer.succeedContext(context)),
  );
  const runtime = buildRuntime(layer, stack);
  await runtime.context();
  const settings = runtime.runSync(PluginSettings);
  const lifetime = stack.move();
  return {
    settings,
    bridge: effectBridge(runtime),
    runtime,
    close: () => lifetime.disposeAsync(),
  };
}

export function settingsFeed(
  defaults: Readonly<Settings>,
  overrides: Partial<Settings> = {},
) {
  let current: Readonly<Settings> = { ...defaults, ...overrides };
  const events = testEvent<Readonly<Settings>>();
  const update = (patch: Partial<Settings>): Readonly<Settings> => {
    if (events.subscribers === 0)
      throw new Error("No layer follows the settings yet");
    current = { ...current, ...patch };
    events.emit(current);
    return current;
  };
  return {
    layer: Layer.mock(PluginSettings, {
      current: Effect.sync(() => current),
      update: (patch) => Effect.sync(() => update(patch as Partial<Settings>)),
      changes: Stream.suspend(() =>
        events.stream.pipe(Stream.prepend([current])),
      ),
    }),
    update,
  };
}
