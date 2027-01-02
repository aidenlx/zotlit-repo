import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { createHash } from "node:crypto";

const BYTES = new TextEncoder().encode("the bytes of each file of Zotero");
export const ZOTERO_FILE_MD5 = createHash("md5").update(BYTES).digest("hex");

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
        stream: (path, options) =>
          zoteroFiles.includes(path)
            ? Stream.make(BYTES)
            : fs.stream(path, options),
      }),
    ),
  ).pipe(Layer.provide(NodeFileSystem.layer));
