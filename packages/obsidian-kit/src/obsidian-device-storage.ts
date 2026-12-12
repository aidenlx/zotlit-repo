import { Context, Effect, Layer, Schema } from "effect";
import type { App } from "obsidian";

import { ObsidianApp } from "#obsidian-app.ts";

export type DeviceStorageSource = Pick<
  App,
  "loadLocalStorage" | "saveLocalStorage"
> & {
  keys(): readonly string[];
};

export function appDeviceStorageSource(
  app: Pick<App, "appId" | "loadLocalStorage" | "saveLocalStorage">,
): DeviceStorageSource {
  return {
    loadLocalStorage: (key): unknown => app.loadLocalStorage(key),
    saveLocalStorage: (key, value) => app.saveLocalStorage(key, value),
    keys: () => {
      const vaultPrefix = `${app.appId}-`;
      return Object.keys(window.localStorage)
        .filter((key) => key.startsWith(vaultPrefix))
        .map((key) => key.slice(vaultPrefix.length));
    },
  };
}

export interface AllVaultsStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
  keys(): readonly string[];
}

export function allVaultsStorage(namespace: string): AllVaultsStorage {
  return {
    get: (key) => window.localStorage.getItem(namespace + key),
    set: (key, value) => {
      window.localStorage.setItem(namespace + key, value);
    },
    remove: (key) => {
      window.localStorage.removeItem(namespace + key);
    },
    keys: () =>
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith(namespace))
        .map((key) => key.slice(namespace.length)),
  };
}

export class DeviceStorageError extends Schema.TaggedError<
  DeviceStorageError,
  { readonly brand: unique symbol }
>()("DeviceStorageError", {
  operation: Schema.Literals(["loadLocalStorage", "saveLocalStorage", "keys"]),
  key: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * Local to this vault on this device. Obsidian loads a missing or malformed value
 * as `null`, and a falsy save removes the key.
 */
export interface DeviceStorageShape {
  load(key: string): Effect.Effect<unknown, DeviceStorageError>;
  save(key: string, value: unknown): Effect.Effect<void, DeviceStorageError>;
  readonly keys: Effect.Effect<readonly string[], DeviceStorageError>;
}

export class DeviceStorage extends Context.Service<
  DeviceStorage,
  DeviceStorageShape
>()("zotlit/obsidian/DeviceStorage") {}

const storageError =
  (operation: DeviceStorageError["operation"], key?: string) =>
  (cause: unknown): DeviceStorageError =>
    DeviceStorageError.make({
      operation,
      key,
      message: cause instanceof Error ? cause.message : String(cause),
      cause,
    });

export function makeDeviceStorage(
  source: DeviceStorageSource,
): DeviceStorage["Service"] {
  return DeviceStorage.of({
    load: Effect.fn("DeviceStorage.load")((key) =>
      Effect.try({
        try: (): unknown => source.loadLocalStorage(key),
        catch: storageError("loadLocalStorage", key),
      }),
    ),
    save: Effect.fn("DeviceStorage.save")((key, value) =>
      Effect.try({
        try: () => source.saveLocalStorage(key, value),
        catch: storageError("saveLocalStorage", key),
      }),
    ),
    keys: Effect.try({
      try: () => source.keys(),
      catch: storageError("keys"),
    }).pipe(Effect.withSpan("DeviceStorage.keys")),
  });
}

export const layerDeviceStorageFrom = (
  source: DeviceStorageSource,
): Layer.Layer<DeviceStorage> =>
  Layer.succeed(DeviceStorage, makeDeviceStorage(source));

export const layerDeviceStorage: Layer.Layer<
  DeviceStorage,
  never,
  ObsidianApp
> = Layer.effect(
  DeviceStorage,
  Effect.gen(function* () {
    const obsidianApp = yield* ObsidianApp;
    return makeDeviceStorage(appDeviceStorageSource(obsidianApp));
  }),
);
