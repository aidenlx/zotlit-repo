import { Context, Effect, Layer, Schema } from "effect";
import type { DataAdapter } from "obsidian";
import { normalizePath } from "obsidian";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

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
    /** `null` when no data is saved, `undefined` when no copy of it can be read. */
    readonly load: Effect.Effect<unknown, PluginDataError>;
    save(data: unknown): Effect.Effect<void, PluginDataError>;
  }
>()("zotlit/obsidian/PluginData") {}

export type PluginDataAdapter = Pick<DataAdapter, "read" | "write" | "exists">;

/** A copy of the data on the disk, as one read finds it. */
type Copy =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Damaged" }
  | {
      readonly _tag: "Complete";
      readonly text: string;
      readonly value: unknown;
    };

// Obsidian's own Vault.writeJson writes data.json with this indent.
const DataJson = Schema.fromJsonString(Schema.Unknown, { space: 2 });

const isMissing = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  cause.code === "ENOENT";

/**
 * The plugin's data.json, with a second copy in data.json.bak. Obsidian
 * writes a file in place: it truncates the file, then writes the text. A
 * reload, a quit or a power loss during that write leaves an empty or partial
 * file. So a save writes the backup before it changes data.json, and a load
 * that finds data.json damaged reads the backup and writes it back. Each
 * write error reaches the caller; Obsidian's `saveData` hides them.
 */
export function layerPluginData(
  directory: string | undefined,
  adapter: PluginDataAdapter,
): Layer.Layer<PluginData> {
  const dataPath = normalizePath(`${directory}/data.json`);
  const backupPath = normalizePath(`${directory}/data.json.bak`);
  return Layer.sync(PluginData, () => {
    // True while data.json can hold a cut write and the backup holds the only
    // complete copy. A save then writes data.json alone and keeps the backup.
    let backupIsOnlyCopy = false;

    const read = (path: string) =>
      Effect.tryPromise({
        try: async () => {
          try {
            return await adapter.read(path);
          } catch (cause) {
            // The mobile adapter gives ENOENT only for a native message
            // that says "does not exist", so ask the adapter as well.
            if (isMissing(cause) || !(await adapter.exists(path))) return null;
            throw cause;
          }
        },
        catch: pluginDataError,
      }).pipe(
        Effect.flatMap((text) =>
          text === null
            ? Effect.succeed<Copy>({ _tag: "Missing" })
            : Schema.decodeEffect(DataJson)(text).pipe(
                Effect.map((value): Copy => ({
                  _tag: "Complete",
                  text,
                  value,
                })),
                Effect.catchTag("SchemaError", () =>
                  Effect.succeed<Copy>({ _tag: "Damaged" }),
                ),
              ),
        ),
      );
    const write = (path: string, text: string) =>
      Effect.tryPromise({
        try: () => adapter.write(path, text),
        catch: pluginDataError,
      });
    // Before a write truncates one file, the other file holds a complete copy.
    const writeData = (text: string) =>
      Effect.gen(function* () {
        if (!backupIsOnlyCopy) {
          yield* write(backupPath, text);
          backupIsOnlyCopy = true;
        }
        yield* write(dataPath, text);
        backupIsOnlyCopy = false;
      }).pipe(Effect.uninterruptible);

    const restore = Effect.gen(function* () {
      const backup = yield* read(backupPath).pipe(
        Effect.catchTag("PluginDataError", (error) =>
          Effect.logWarning("Could not read data.json.bak").pipe(
            Effect.annotateLogs({ error }),
            Effect.as<Copy>({ _tag: "Damaged" }),
          ),
        ),
      );
      if (backup._tag !== "Complete") {
        yield* Effect.logWarning(
          "data.json is not valid JSON, and data.json.bak holds no copy to restore",
        );
        return undefined;
      }
      yield* Effect.logWarning(
        "data.json is not valid JSON; restoring it from data.json.bak",
      );
      backupIsOnlyCopy = true;
      yield* writeData(backup.text).pipe(
        Effect.catchTag("PluginDataError", (error) =>
          Effect.logError("Could not restore data.json from its backup").pipe(
            Effect.annotateLogs({ error }),
          ),
        ),
      );
      return backup.value;
    });

    return PluginData.of({
      load: Effect.gen(function* () {
        const data = yield* read(dataPath);
        switch (data._tag) {
          case "Missing":
            return null;
          case "Complete":
            return data.value;
          case "Damaged":
            return yield* restore;
        }
      }).pipe(withLogCategory("settings"), Effect.withSpan("PluginData.load")),
      save: Effect.fn("PluginData.save")(function* (data: unknown) {
        const text = yield* Schema.encodeEffect(DataJson)(data).pipe(
          Effect.mapError((error) => pluginDataError(error)),
        );
        yield* writeData(text);
      }),
    });
  });
}
