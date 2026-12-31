import type { VaultEvent } from "#obsidian-vault.ts";
import { it } from "@effect/vitest";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Scope,
  Stream,
} from "effect";
import { dirname } from "node:path/posix";
import { TFile } from "obsidian";
import { assert, expect, vi } from "vitest";

import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";

import { MemoryVault } from "./__fixtures__/obsidian-vault.ts";

import { layerVaultFrom, Vault } from "#obsidian-vault.ts";
import { ensureVaultFolder, ensureVaultParentFolder } from "#vault-folder.ts";

const NAMES = ["create", "modify", "rename", "delete"] as const;

const open = Effect.fnUntraced(function* (layer: Layer.Layer<Vault>) {
  const scopeResult = yield* Effect.scope;
  const scope = yield* Scope.fork(scopeResult);
  const context = yield* Layer.buildWithScope(layer, scope);
  return { scope, vault: Context.get(context, Vault) };
});

it.effect("owns one listener per event name until the layer closes", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    const { scope } = yield* open(layerVaultFrom(source));
    expect(NAMES.map((name) => source.listenerCount(name))).toEqual([
      1, 1, 1, 1,
    ]);
    yield* Scope.close(scope, Exit.void);
    expect(NAMES.map((name) => source.listenerCount(name))).toEqual([
      0, 0, 0, 0,
    ]);
  }),
);

it.effect(
  "reads a path through the adapter, failing FileNotFound on ENOENT",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      source.contents.set("raw.md", "on disk");
      const { vault } = yield* open(layerVaultFrom(source));
      const path = yield* vault.readPath("raw.md");
      expect(path).toBe("on disk");
      const error = yield* Effect.flip(vault.readPath("gone.md"));
      expect(error).toMatchObject({
        _tag: "FileNotFound",
        path: "gone.md",
        cause: { code: "ENOENT" },
      });
    }),
);

it.effect("fails any other adapter rejection with VaultError", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    const denied = Object.assign(new Error("EACCES: raw.md"), {
      code: "EACCES",
    });
    Object.assign(source.adapter, { read: () => Promise.reject(denied) });
    const { vault } = yield* open(layerVaultFrom(source));
    const error = yield* Effect.flip(vault.readPath("raw.md"));
    expect(error).toMatchObject({
      _tag: "VaultError",
      operation: "readPath",
      path: "raw.md",
      message: "EACCES: raw.md",
      cause: denied,
    });
  }),
);

it.effect(
  "fails create with FileExists when the vault cache holds the path",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      source.add("a.md", "held");
      source.addFolder("Folder");
      const { vault } = yield* open(layerVaultFrom(source));
      const create = vi.spyOn(source, "create");
      const file = yield* Effect.flip(vault.create("a.md", ""));
      const folder = yield* Effect.flip(vault.create("Folder", ""));
      expect([file._tag, file.path]).toEqual(["FileExists", "a.md"]);
      expect([folder._tag, folder.path]).toEqual(["FileExists", "Folder"]);
      expect(create).not.toHaveBeenCalled();
      expect(source.contents.get("a.md")).toBe("held");
    }),
);

it.effect(
  "fails create with FileExists at the real path of a case variant",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      source.addFolder("Notes");
      source.add("Notes/a.md", "held");
      const { vault } = yield* open(layerVaultFrom(source));
      const create = vi.spyOn(source, "create");
      const error = yield* Effect.flip(vault.create("notes/A.md", ""));
      expect([error._tag, error.path]).toEqual(["FileExists", "Notes/a.md"]);
      expect(create).not.toHaveBeenCalled();
    }),
);

it.effect(
  "creates a binary file, and fails with FileExists when the vault holds the path",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      const { vault } = yield* open(layerVaultFrom(source));
      const bytes = new Uint8Array([1, 2, 3]).buffer;
      const file = yield* vault.createBinary("logs.zip", bytes);
      expect(file.path).toBe("logs.zip");
      expect(source.binaries.get("logs.zip")).toBe(bytes);
      const createBinary = vi.spyOn(source, "createBinary");
      const error = yield* Effect.flip(vault.createBinary("logs.zip", bytes));
      expect([error._tag, error.path]).toEqual(["FileExists", "logs.zip"]);
      expect(createBinary).not.toHaveBeenCalled();
    }),
);

it.effect("creates a file under the real path of a case-variant parent", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    source.addFolder("Templates");
    const { vault } = yield* open(layerVaultFrom(source));
    const file = yield* vault.create("templates/a.md", "text");
    expect(file.path).toBe("Templates/a.md");
    expect(source.getFileByPath("templates/a.md")).toBeNull();
  }),
);

it.effect("reuses a case-variant folder instead of creating another", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    source.addFolder("Templates");
    const { vault } = yield* open(layerVaultFrom(source));
    const createFolder = vi.spyOn(source, "createFolder");
    yield* ensureVaultParentFolder("templates/a.md").pipe(
      Effect.provideService(Vault, vault),
    );
    expect(createFolder).not.toHaveBeenCalled();
  }),
);

it.effect(
  "gives one new folder to each note that needs it at the same time",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      const disk = new Set<string>();
      vi.spyOn(source, "createFolder").mockImplementation(async (path) => {
        await Promise.resolve();
        if (disk.has(path)) throw new Error("Folder already exists.");
        for (let held = path; held !== "."; held = dirname(held))
          disk.add(held);
        await Promise.resolve();
        for (const held of disk)
          if (!source.getFolderByPath(held)) source.addFolder(held);
        return source.getFolderByPath(path)!;
      });
      const { vault } = yield* open(layerVaultFrom(source));
      yield* Effect.forEach(
        ["Articles/2020/a.md", "Articles/2020/b.md", "Articles/c.md"],
        (path) => ensureVaultParentFolder(path),
        { concurrency: "unbounded" },
      ).pipe(Effect.provideService(Vault, vault));
      expect([...source.folders.keys()].sort()).toEqual([
        "Articles",
        "Articles/2020",
      ]);
    }),
);

it.effect("fails with VaultFolderBlockedError on a case-variant file", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    source.add("Templates");
    const { vault } = yield* open(layerVaultFrom(source));
    const error = yield* Effect.flip(
      ensureVaultFolder("templates").pipe(Effect.provideService(Vault, vault)),
    );
    expect(error._tag).toBe("VaultFolderBlockedError");
  }),
);

it.effect(
  "fails a rejected call with VaultError, keeping Obsidian's error",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      const refused = new Error("File already exists.");
      vi.spyOn(source, "create").mockRejectedValueOnce(refused);
      const { vault } = yield* open(layerVaultFrom(source));
      const error = yield* Effect.flip(vault.create("A.md", ""));
      assert(error._tag === "VaultError");
      expect([error.operation, error.path, error.message]).toEqual([
        "create",
        "A.md",
        "File already exists.",
      ]);
      expect(error.cause).toBe(refused);
      const missing = new TFile();
      missing.path = "gone.md";
      const read = yield* Effect.flip(vault.read(missing));
      expect([read.operation, read.path]).toEqual(["read", "gone.md"]);
    }),
);

it.effect("streams the events of every name in Obsidian's order", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    const { vault } = yield* open(layerVaultFrom(source));
    const received = yield* Queue.unbounded<VaultEvent["_tag"]>();
    yield* forkEach(vault.changes, (event) =>
      Queue.offer(received, event._tag),
    );
    const note = source.add("a.md");
    source.rename(note, "b.md");
    source.modify(note, "text");
    source.remove("b.md");
    const tags = [];
    for (let i = 0; i < 4; i++) {
      const item = yield* Queue.take(received);
      tags.push(item);
    }
    expect(tags).toEqual(["create", "rename", "modify", "delete"]);
  }),
);

it.effect(
  "hands each event to an idle consumer inside Obsidian's callback",
  () =>
    Effect.gen(function* () {
      const source = new MemoryVault();
      const { vault } = yield* open(layerVaultFrom(source));
      const handled: string[] = [];
      yield* forkEach(filterTag(vault.changes, "create"), (event) => {
        handled.push(event.file.path);
      });
      source.add("a.md");
      expect(handled).toEqual(["a.md"]);
    }),
);

it.effect("carries Obsidian's arguments on each event", () =>
  Effect.gen(function* () {
    const source = new MemoryVault();
    const { vault } = yield* open(layerVaultFrom(source));
    const fiber = yield* vault.changes.pipe(
      Stream.take(2),
      Stream.runCollect,
      Effect.forkScoped({ startImmediately: true }),
    );
    const note = source.add("a.md");
    source.rename(note, "b.md");
    expect([...(yield* Fiber.join(fiber))]).toEqual([
      { _tag: "create", file: note },
      { _tag: "rename", file: note, oldPath: "a.md" },
    ]);
  }),
);
