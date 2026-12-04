import { Context, Effect, Layer, Schema } from "effect";
import type { Plugin } from "obsidian";

export class PluginDataError extends Schema.TaggedError<
  PluginDataError,
  { readonly brand: unique symbol }
>()("PluginDataError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const pluginDataError = (cause: unknown) =>
  PluginDataError.make({
    message: Error.isError(cause) ? cause.message : String(cause),
    cause,
  });

export class PluginData extends Context.Service<
  PluginData,
  {
    readonly load: Effect.Effect<unknown, PluginDataError>;
    save(data: unknown): Effect.Effect<void, PluginDataError>;
  }
>()("zotlit/obsidian/PluginData") {}

export function layerPluginData(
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
