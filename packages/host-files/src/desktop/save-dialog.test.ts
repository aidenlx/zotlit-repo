import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, FileSystem, Layer } from "effect";
import { join } from "node:path";
import { afterEach, vi } from "vitest";

import * as electron from "@zotlit/obsidian-desktop/require.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { layerSaveDialog } from "./save-dialog.ts";

import { HostFiles } from "#obsidian/service.ts";

const FILE = {
  name: "log.zip",
  type: "application/zip",
  bytes: new Uint8Array([80, 75, 5, 6, 0, 255]),
};

afterEach(() => {
  vi.restoreAllMocks();
});

const layer = layerSaveDialog.pipe(Layer.provideMerge(NodeFileSystem.layer));

const save = HostFiles.use((files) => files.save(FILE));

interface DialogAnswer {
  readonly canceled: boolean;
  readonly filePath: string;
}

function answerDialog(answer: DialogAnswer | Promise<DialogAnswer>) {
  const showSaveDialog = vi.fn(async () => answer);
  vi.spyOn(electron, "requireDialog").mockReturnValue(
    stubService<ReturnType<typeof electron.requireDialog>>("dialog", {
      showSaveDialog,
    }),
  );
  return showSaveDialog;
}

describe("save", () => {
  it.effect("writes the bytes where the user chose", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      const path = join(folder, "renamed.zip");
      const dialog = answerDialog({ canceled: false, filePath: path });
      const outcome = yield* save;
      expect(outcome).toEqual({ kind: "saved", path });
      expect(dialog).toHaveBeenCalledWith({ defaultPath: "log.zip" });
      const written = yield* fileSystem.readFile(path);
      expect(new Uint8Array(written)).toEqual(FILE.bytes);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("answers null when the user closes the dialog", () =>
    Effect.gen(function* () {
      answerDialog({ canceled: true, filePath: "" });
      const outcome = yield* save;
      expect(outcome).toBeNull();
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "writes no file when the caller ends while the dialog is open",
    () => {
      const writeFile = vi.fn(() => Effect.void);
      return Effect.gen(function* () {
        const answer = Promise.withResolvers<DialogAnswer>();
        const dialog = answerDialog(answer.promise);
        const caller = yield* Effect.forkChild(save, {
          startImmediately: true,
        });
        expect(dialog).toHaveBeenCalledOnce();
        yield* Fiber.interrupt(caller);
        answer.resolve({ canceled: false, filePath: "/log.zip" });
        yield* Effect.promise(() => answer.promise);
        yield* Effect.yieldNow;
        expect(writeFile).not.toHaveBeenCalled();
      }).pipe(
        Effect.provide(
          layerSaveDialog.pipe(
            Layer.provide(FileSystem.layerNoop({ writeFile })),
          ),
        ),
      );
    },
  );

  it.effect("fails when the file cannot be written", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const folder = yield* fileSystem.makeTempDirectoryScoped();
      answerDialog({ canceled: false, filePath: folder });
      const error = yield* Effect.flip(save);
      expect(error._tag).toBe("HostFileError");
    }).pipe(Effect.provide(layer)),
  );
});
