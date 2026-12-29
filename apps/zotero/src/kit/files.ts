import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";

export class ZoteroFiles extends Context.Service<
  ZoteroFiles,
  {
    readonly uri: (path: string) => string;
    readonly temporary: (
      dir: string,
      name: string,
      text: string,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/ZoteroFiles") {}

export const layerZoteroFiles = Layer.succeed(ZoteroFiles, {
  uri: (path) => Zotero.File.pathToFileURI(path),
  temporary: Effect.fnUntraced(function* (
    dir: string,
    name: string,
    text: string,
  ) {
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const path = PathUtils.join(dir, name);
        await Zotero.File.putContentsAsync(path, text);
        return path;
      }),
      (path) => Effect.promise(() => Zotero.File.removeIfExists(path)),
    );
  }),
});
