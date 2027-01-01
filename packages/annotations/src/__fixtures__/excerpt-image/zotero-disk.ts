import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Effect, FileSystem, Layer } from "effect";

export const layerZoteroDisk = (zoteroFiles: readonly string[]) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) =>
      FileSystem.FileSystem.of({
        ...fs,
        exists: (path) =>
          path.startsWith("/zotero/")
            ? Effect.succeed(zoteroFiles.includes(path))
            : fs.exists(path),
      }),
    ),
  ).pipe(Layer.provide(NodeFileSystem.layer));
