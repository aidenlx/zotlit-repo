import { Effect, Fiber, Layer, Scope } from "effect";
import { Base64 } from "effect/encoding";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";

import { hostFiles } from "#obsidian/host-files.ts";
import { HostFileError, HostFiles } from "#obsidian/service.ts";

interface CacheFile {
  readonly directory: "CACHE";
  readonly path: string;
}

export interface CapacitorFilesystem {
  /** With no `encoding`, `data` is base64. */
  writeFile(
    file: CacheFile & { readonly data: string; readonly recursive: true },
  ): Promise<unknown>;
  /** Rejects when the folder does not exist. */
  rmdir(folder: CacheFile & { readonly recursive: true }): Promise<unknown>;
  /** Obsidian adds it to the Capacitor plugin. */
  open(file: CacheFile & { readonly share: true }): Promise<unknown>;
}

declare global {
  interface Window {
    readonly Capacitor: {
      readonly Plugins: { readonly Filesystem: CapacitorFilesystem };
    };
  }
}

export const SHARED_FOLDER = "zotlit-share";

const inCache = (path: string): CacheFile => ({ directory: "CACHE", path });

const nativeCall = (
  call: (filesystem: CapacitorFilesystem) => Promise<unknown>,
) =>
  Effect.tryPromise({
    try: () => call(window.Capacitor.Plugins.Filesystem),
    catch: (cause) => HostFileError.make({ cause }),
  });

/**
 * The app that receives the file reads it after the sheet opens, and
 * the system does not tell when, so a file stays in the cache until the plugin unloads.
 */
export const layerShareSheet = Layer.effect(
  HostFiles,
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const { closeSettings } = yield* PluginHost;
    const remove = (path: string) =>
      Effect.ignore(
        nativeCall((native) =>
          native.rmdir({ ...inCache(path), recursive: true }),
        ),
      );
    const lastSessionRemoved = yield* Effect.forkScoped(remove(SHARED_FOLDER));
    let saves = 0;
    return hostFiles(
      Effect.fnUntraced(function* ({ name, bytes }) {
        yield* Fiber.join(lastSessionRemoved);
        const folder = `${SHARED_FOLDER}/${++saves}`;
        const file = inCache(`${folder}/${name}`);
        yield* Effect.acquireRelease(
          nativeCall((native) =>
            native.writeFile({
              ...file,
              data: Base64.encode(bytes),
              recursive: true,
            }),
          ),
          () => remove(folder),
        ).pipe(Scope.provide(scope));
        // On iOS the settings are a window of their own, and `open` settles with no sheet while it covers the app.
        yield* closeSettings;
        yield* nativeCall((native) => native.open({ ...file, share: true }));
        return { kind: "handed-over" };
      }),
    );
  }),
);
