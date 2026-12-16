import { Effect, Layer } from "effect";
import type { Plugin } from "obsidian";

import { PluginData, PluginDataError } from "#obsidian/settings/plugin-data.ts";

const pluginDataError = (cause: unknown) =>
  PluginDataError.make({
    message: Error.isError(cause) ? cause.message : String(cause),
    cause,
  });

export function testPluginData(initial: unknown = null) {
  const store = { current: initial, saved: [] as unknown[] };
  const service = PluginData.of({
    load: Effect.sync(() => structuredClone(store.current)),
    save: (data) =>
      Effect.sync(() => {
        store.current = structuredClone(data);
        store.saved.push(store.current);
      }),
  });
  return { store, service, layer: Layer.succeed(PluginData, service) };
}

/**
 * The plugin data over a `loadData` and `saveData` pair, for a test that
 * stands in a plugin object for data.json.
 */
export function layerPluginDataOf(
  plugin: Pick<Plugin, "loadData" | "saveData">,
): Layer.Layer<PluginData> {
  return Layer.succeed(
    PluginData,
    PluginData.of({
      load: Effect.tryPromise({
        try: (): Promise<unknown> => plugin.loadData(),
        catch: pluginDataError,
      }),
      save: Effect.fn("PluginData.save")((data) =>
        Effect.tryPromise({
          try: () => plugin.saveData(data),
          catch: pluginDataError,
        }),
      ),
    }),
  );
}
