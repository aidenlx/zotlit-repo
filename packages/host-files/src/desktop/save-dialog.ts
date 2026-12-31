import { Effect, FileSystem, Layer } from "effect";

import { requireDialog } from "@zotlit/obsidian-desktop/require.ts";

import { hostFiles } from "#obsidian/host-files.ts";
import { HostFileError, HostFiles } from "#obsidian/service.ts";

export const layerSaveDialog = Layer.effect(
  HostFiles,
  Effect.map(FileSystem.FileSystem, (fileSystem) =>
    hostFiles(
      Effect.fnUntraced(function* (file) {
        const { canceled, filePath } = yield* Effect.tryPromise({
          try: () => requireDialog().showSaveDialog({ defaultPath: file.name }),
          catch: (cause) => HostFileError.make({ cause }),
        });
        if (canceled) return null;
        yield* fileSystem
          .writeFile(filePath, file.bytes)
          .pipe(Effect.mapError((cause) => HostFileError.make({ cause })));
        return { kind: "saved", path: filePath };
      }),
    ),
  ),
);
