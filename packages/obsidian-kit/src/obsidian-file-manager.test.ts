import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TFile } from "obsidian";
import { expect, vi } from "vitest";

import { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";

import { MemoryFileManager } from "./__fixtures__/obsidian-file-manager.ts";
import { MemoryVault } from "./__fixtures__/obsidian-vault.ts";

import { FileManager, layerFileManagerFrom } from "#obsidian-file-manager.ts";
import { layerVaultFrom } from "#obsidian-vault.ts";

function file(path: string): TFile {
  const file = new TFile();
  file.path = path;
  return file;
}

const over = (source: MemoryFileManager, vault = new MemoryVault()) =>
  Effect.service(FileManager).pipe(
    Effect.provide(
      layerFileManagerFrom(source).pipe(Layer.provide(layerVaultFrom(vault))),
    ),
  );

it.effect("moves a file under the real path of a case-variant parent", () =>
  Effect.gen(function* () {
    const source = new MemoryFileManager();
    const vault = new MemoryVault();
    const note = vault.add("a.md");
    vault.addFolder("Notes");
    const files = yield* over(source, vault);
    yield* files.renameFile(note, "notes/a.md");
    expect(note.path).toBe("Notes/a.md");
  }),
);

it.effect(
  "fails renameFile with FileExists when the vault cache holds the path",
  () =>
    Effect.gen(function* () {
      const source = new MemoryFileManager();
      const vault = new MemoryVault();
      const note = vault.add("a.md");
      vault.add("b.md");
      vault.addFolder("Folder");
      const rename = vi.spyOn(source, "renameFile");
      const files = yield* over(source, vault);
      const onFile = yield* Effect.flip(files.renameFile(note, "b.md"));
      const onFolder = yield* Effect.flip(files.renameFile(note, "Folder"));
      expect([onFile._tag, onFile.path]).toEqual(["FileExists", "b.md"]);
      expect([onFolder._tag, onFolder.path]).toEqual(["FileExists", "Folder"]);
      expect(rename).not.toHaveBeenCalled();
      expect(note.path).toBe("a.md");
    }),
);

it.effect(
  "renames to the file's own path or a case-only change without a collision",
  () =>
    Effect.gen(function* () {
      const source = new MemoryFileManager();
      const vault = new MemoryVault();
      const note = vault.add("a.md");
      const files = yield* over(source, vault);
      yield* files.renameFile(note, "a.md");
      yield* files.renameFile(note, "A.md");
      expect(source.renames).toEqual([
        { from: "a.md", to: "a.md" },
        { from: "a.md", to: "A.md" },
      ]);
    }),
);

it.effect("moves a file to the trash through trashFile", () =>
  Effect.gen(function* () {
    const source = new MemoryFileManager();
    const files = yield* over(source);
    const note = file("a.md");
    yield* files.trashFile(note);
    expect(source.trashed).toEqual([note]);

    const cause = new Error("File is locked");
    source.failNext = cause;
    const error = yield* Effect.flip(files.trashFile(note));
    expect(error).toEqual(
      VaultError.make({
        operation: "trashFile",
        path: "a.md",
        message: "File is locked",
        cause,
      }),
    );
  }),
);

it.effect("fails trashFile when the system trash refuses the file", () =>
  Effect.gen(function* () {
    const source = new MemoryFileManager();
    source.systemTrashRefuses = true;
    const files = yield* over(source);
    const error = yield* Effect.flip(files.trashFile(file("a.md")));
    expect(error).toBeInstanceOf(VaultError);
    expect(error.operation).toBe("trashFile");
    expect(error.path).toBe("a.md");
  }),
);

it.effect("fails processFrontMatter with VaultError when fn throws", () =>
  Effect.gen(function* () {
    const files = yield* over(new MemoryFileManager());
    const error = yield* Effect.flip(
      files.processFrontMatter(file("a.md"), () => {
        throw new Error("bad value");
      }),
    );
    expect(error).toBeInstanceOf(VaultError);
    expect(error.operation).toBe("processFrontMatter");
    expect(error.path).toBe("a.md");
    expect(error.message).toBe("bad value");
  }),
);
