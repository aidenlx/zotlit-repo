import type { FileToSave } from "#obsidian/service.ts";
import { Effect, Layer } from "effect";

import { HostFiles } from "#obsidian/service.ts";

export function savedFiles() {
  const files: FileToSave[] = [];
  return {
    files,
    layer: Layer.mock(HostFiles)({
      save: (file) =>
        Effect.sync(() => {
          files.push(file);
          return { kind: "handed-over" };
        }),
    }),
  };
}
