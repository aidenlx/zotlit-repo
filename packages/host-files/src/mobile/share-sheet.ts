import { Effect, Fiber, Layer, Scope } from "effect";
import { Base64 } from "effect/encoding";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type {
  CacheFile,
  NativeFilesystem,
} from "@zotlit/obsidian-mobile/capacitor.ts";
import { capacitorPlugins } from "@zotlit/obsidian-mobile/capacitor.ts";

import { hostFiles } from "#obsidian/host-files.ts";
import { HostFileError, HostFiles } from "#obsidian/service.ts";

const inCache = (path: string): CacheFile => ({ directory: "CACHE", path });

const nativeCall = (call: (filesystem: NativeFilesystem) => Promise<unknown>) =>
  Effect.tryPromise({
    try: () => call(capacitorPlugins().Filesystem),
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
    const { closeSettings, manifest } = yield* PluginHost;
    // The cache belongs to the app, so all plugins write to the same one.
    const sharedFolder = `${manifest.id}-share`;
    const remove = (path: string) =>
      Effect.ignore(
        nativeCall((native) =>
          native.rmdir({ ...inCache(path), recursive: true }),
        ),
      );
    const lastSessionRemoved = yield* Effect.forkScoped(remove(sharedFolder));
    let saves = 0;
    return hostFiles(
      Effect.fnUntraced(function* ({ name, bytes }) {
        yield* Fiber.join(lastSessionRemoved);
        const folder = `${sharedFolder}/${++saves}`;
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
