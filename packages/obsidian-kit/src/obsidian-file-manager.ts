import { Context, Effect, Layer } from "effect";
import type {
  FileManager as ObsidianFileManager,
  TAbstractFile,
  TFile,
} from "obsidian";
import { normalizePath } from "obsidian";

import { FileExists, vaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";

import { ObsidianApp } from "#obsidian-app.ts";
import { Vault } from "#obsidian-vault.ts";

export type FileManagerSource = Pick<
  ObsidianFileManager,
  "processFrontMatter" | "renameFile" | "generateMarkdownLink"
> & {
  /** Obsidian types this `Promise<void>`, but resolves `false` for a file that it keeps. */
  trashFile(file: TAbstractFile): Promise<unknown>;
};

export interface FileManagerShape {
  /**
   * Writes the Properties from disk: a caller that may find an open editor uses
   * `live-text.ts`. Obsidian skips a file that is not `.md` without an error, and
   * gives `fn` an empty object for a block that holds no map, which it then
   * overwrites.
   */
  processFrontMatter(
    file: TFile,
    fn: (frontmatter: Record<string, unknown>) => void,
  ): Effect.Effect<void, VaultError>;
  /**
   * While another rename updates links, Obsidian queues this one and resolves at
   * once: the file has not moved yet, and a failure rejects the other call.
   */
  renameFile(
    file: TFile,
    newPath: string,
  ): Effect.Effect<void, FileExists | VaultError>;
  generateMarkdownLink(
    file: TFile,
    sourcePath: string,
    options?: { readonly subpath?: string; readonly alias?: string },
  ): Effect.Effect<string>;
  /**
   * Obsidian chooses the system trash, the vault trash or a permanent delete from
   * the user's settings. Fails when the system trash refuses the file: the file
   * stays in the vault, and Obsidian has already shown a notice.
   */
  trashFile(file: TAbstractFile): Effect.Effect<void, VaultError>;
}

export type MarkdownLinker = (
  file: TFile,
  sourcePath: string,
  options?: { readonly subpath?: string; readonly alias?: string },
) => string;

export class FileManager extends Context.Service<
  FileManager,
  FileManagerShape
>()("zotlit/obsidian/FileManager") {}

export const makeFileManager = Effect.fnUntraced(function* (
  source: FileManagerSource,
) {
  // Each member of `source` is read when a call needs it, so that a test that
  // uses none can build the layer.
  const vault = yield* Vault;
  return FileManager.of({
    processFrontMatter: Effect.fn("FileManager.processFrontMatter")(
      (file, fn) =>
        Effect.tryPromise({
          try: () => source.processFrontMatter(file, fn),
          catch: vaultError("processFrontMatter", file.path),
        }),
    ),
    renameFile: Effect.fn("FileManager.renameFile")(function* (file, newPath) {
      const path = normalizePath(newPath);
      const held = yield* vault.getAbstractFileByPath(path);
      if (held !== null && held !== file)
        return yield* FileExists.make({ path });
      const target = yield* vault.underHeldParent(path);
      yield* Effect.tryPromise({
        try: () => source.renameFile(file, target),
        // Read before the call, because Obsidian can change the path of the file object.
        catch: vaultError("renameFile", file.path),
      });
    }),
    generateMarkdownLink: Effect.fn("FileManager.generateMarkdownLink")(
      (file, sourcePath, options = {}) =>
        Effect.sync(() =>
          source.generateMarkdownLink(
            file,
            sourcePath,
            options.subpath,
            options.alias,
          ),
        ),
    ),
    trashFile: Effect.fn("FileManager.trashFile")((file) =>
      Effect.tryPromise({
        try: async () => {
          if ((await source.trashFile(file)) === false)
            throw new Error("Obsidian did not move the file to the trash.");
        },
        catch: vaultError("trashFile", file.path),
      }),
    ),
  });
});

export const layerFileManagerFrom = (
  source: FileManagerSource,
): Layer.Layer<FileManager, never, Vault> =>
  Layer.effect(FileManager, makeFileManager(source));

export const layerFileManager: Layer.Layer<
  FileManager,
  never,
  ObsidianApp | Vault
> = Layer.effect(
  FileManager,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    return yield* makeFileManager(app.fileManager);
  }),
);

/** A synchronous call for the Template rendering, which produces links inline. */
export const markdownLinker: Effect.Effect<MarkdownLinker, never, FileManager> =
  Effect.gen(function* () {
    const context = yield* Effect.context<FileManager>();
    const run = Effect.runSyncWith(context);
    return (file, sourcePath, options) =>
      run(
        Effect.flatMap(FileManager, (fileManager) =>
          fileManager.generateMarkdownLink(file, sourcePath, options),
        ),
      );
  });
