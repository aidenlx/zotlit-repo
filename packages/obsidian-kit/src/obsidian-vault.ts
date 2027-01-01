import type { ObsidianEventEmitter } from "#obsidian-event-source.ts";
import type { Stream } from "effect";
import { Context, Effect, Layer, Semaphore } from "effect";
import type {
  App,
  DataAdapter,
  DataWriteOptions,
  TAbstractFile,
  Vault as ObsidianVault,
} from "obsidian";
import { TFile, TFolder } from "obsidian";

import { isErrno } from "@zotlit/plugin-kernel/errno.ts";
import {
  FileExists,
  FileNotFound,
  vaultError,
  VaultFolderBlockedError,
} from "@zotlit/plugin-kernel/vault-errors.ts";
import type { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import { basename, dirname } from "@zotlit/plugin-kernel/vault-path.ts";

import { joinFolderPath } from "#ensure-folder.ts";
import { ObsidianApp } from "#obsidian-app.ts";
import { obsidianEventSource } from "#obsidian-event-source.ts";

export function vaultTextWriter({
  vault,
}: Pick<App, "vault">): Pick<
  DataAdapter,
  "stat" | "exists" | "read" | "write" | "append"
> {
  return {
    stat: (path) => vault.adapter.stat(path),
    exists: (path, sensitive) => vault.adapter.exists(path, sensitive),
    read: (path) => vault.adapter.read(path),
    write: (path, text, options) => vault.adapter.write(path, text, options),
    append: (path, text, options) => vault.adapter.append(path, text, options),
  };
}

export type VaultEvent =
  | { readonly _tag: "create"; readonly file: TAbstractFile }
  | { readonly _tag: "modify"; readonly file: TAbstractFile }
  | {
      readonly _tag: "rename";
      readonly file: TAbstractFile;
      readonly oldPath: string;
    }
  | { readonly _tag: "delete"; readonly file: TAbstractFile };

export type LinkFormat = "shortest" | "relative" | "absolute";

export type VaultSource = Pick<
  ObsidianVault,
  | "read"
  | "cachedRead"
  | "process"
  | "create"
  | "createBinary"
  | "createFolder"
  | "trash"
  | "getFileByPath"
  | "getFolderByPath"
  | "getAbstractFileByPath"
  | "getAbstractFileByPathInsensitive"
  | "getMarkdownFiles"
> & {
  readonly adapter: Pick<DataAdapter, "read">;
  getConfig(key: "attachmentFolderPath"): string;
  getConfig(key: "newLinkFormat"): LinkFormat;
} & ObsidianEventEmitter;

export interface VaultShape {
  read(file: TFile): Effect.Effect<string, VaultError>;
  /** Can reuse contents that Obsidian already holds. */
  cachedRead(file: TFile): Effect.Effect<string, VaultError>;
  /** Reads through the adapter, for a file outside the vault cache. */
  readPath(path: string): Effect.Effect<string, FileNotFound | VaultError>;
  process(
    file: TFile,
    fn: (data: string) => string,
    options?: DataWriteOptions,
  ): Effect.Effect<string, VaultError>;
  /**
   * Fails when the parent folder is missing. For a path that Obsidian does not
   * index, such as a dot folder, Obsidian writes the file and gives `null`
   * against its own type.
   */
  create(
    path: string,
    data: string,
    options?: DataWriteOptions,
  ): Effect.Effect<TFile, FileExists | VaultError>;
  createBinary(
    path: string,
    data: ArrayBuffer,
  ): Effect.Effect<TFile, FileExists | VaultError>;
  /**
   * Makes the missing parents too, and keeps a folder that the vault cache holds.
   * One call at a time: Obsidian refuses a folder that is on the disk but not yet
   * in the cache.
   */
  ensureFolder(
    path: string,
  ): Effect.Effect<void, VaultError | VaultFolderBlockedError>;
  trash(file: TAbstractFile, system: boolean): Effect.Effect<void, VaultError>;
  getFileByPath(path: string): Effect.Effect<TFile | null>;
  getFolderByPath(path: string): Effect.Effect<TFolder | null>;
  getAbstractFileByPath(path: string): Effect.Effect<TAbstractFile | null>;
  /**
   * The path under the parent's cached spelling. Create or rename there: a disk
   * that folds case can accept another spelling, and Obsidian then reports a file
   * that its parent does not hold.
   */
  underHeldParent(path: string): Effect.Effect<string>;
  getAbstractFileByPathInsensitive(
    path: string,
  ): Effect.Effect<TAbstractFile | null>;
  readonly getMarkdownFiles: Effect.Effect<TFile[]>;
  /** The setting "Default location for new attachments": "/", "./", "./<folder>" or a folder path. */
  readonly attachmentLocation: Effect.Effect<string>;
  readonly newLinkFormat: Effect.Effect<LinkFormat>;
  readonly changes: Stream.Stream<VaultEvent>;
}

export class Vault extends Context.Service<Vault, VaultShape>()(
  "zotlit/obsidian/Vault",
) {}

const call = <A>(
  operation: string,
  path: string,
  run: () => Promise<A>,
): Effect.Effect<A, VaultError> =>
  Effect.tryPromise({ try: run, catch: vaultError(operation, path) });

export const makeVault = Effect.fnUntraced(function* (source: VaultSource) {
  const events = yield* obsidianEventSource<VaultEvent>();
  yield* events.listen(source, "create", (file: TAbstractFile) => ({
    _tag: "create",
    file,
  }));
  yield* events.listen(source, "modify", (file: TAbstractFile) => ({
    _tag: "modify",
    file,
  }));
  yield* events.listen(
    source,
    "rename",
    (file: TAbstractFile, oldPath: string) => ({
      _tag: "rename",
      file,
      oldPath,
    }),
  );
  yield* events.listen(source, "delete", (file: TAbstractFile) => ({
    _tag: "delete",
    file,
  }));
  const folderTurn = yield* Semaphore.make(1);
  const underHeldParent = (path: string): string => {
    const parent = heldParent(path);
    return parent ? joinFolderPath(parent.path, basename(path)) : path;
  };
  const heldParent = (path: string): TFolder | null => {
    const parent = dirname(path);
    const held =
      parent === "."
        ? source.getFolderByPath("/")
        : source.getAbstractFileByPathInsensitive(parent);
    return held instanceof TFolder ? held : null;
  };
  // Most creates miss, so this looks at the children of the parent and does not
  // walk the full vault.
  const heldInAnyCase = (path: string): TAbstractFile | null => {
    const exact = source.getAbstractFileByPath(path);
    if (exact) return exact;
    const name = basename(path).toLowerCase();
    return (
      heldParent(path)?.children.find(
        // oxlint-disable-next-line zotlit-search/no-lowercase-match -- a path compares as the file system does, which ignores letter case and keeps accents
        (child) => basename(child.path).toLowerCase() === name,
      ) ?? null
    );
  };
  const createNew = (
    operation: string,
    path: string,
    write: (target: string) => Promise<TFile>,
  ): Effect.Effect<TFile, FileExists | VaultError> => {
    const held = heldInAnyCase(path);
    if (held) return Effect.fail(FileExists.make({ path: held.path }));
    const target = underHeldParent(path);
    return call(operation, target, () => write(target));
  };
  return Vault.of({
    read: Effect.fn("Vault.read")((file) =>
      call("read", file.path, () => source.read(file)),
    ),
    cachedRead: Effect.fn("Vault.cachedRead")((file) =>
      call("cachedRead", file.path, () => source.cachedRead(file)),
    ),
    readPath: Effect.fn("Vault.readPath")((path) =>
      Effect.tryPromise({
        try: () => source.adapter.read(path),
        catch: (cause) =>
          isErrno(cause, "ENOENT")
            ? FileNotFound.make({ path, cause })
            : vaultError("readPath", path)(cause),
      }),
    ),
    process: Effect.fn("Vault.process")((file, fn, options) =>
      call("process", file.path, () => source.process(file, fn, options)),
    ),
    create: Effect.fn("Vault.create")((path, data, options) =>
      createNew("create", path, (target) =>
        source.create(target, data, options),
      ),
    ),
    createBinary: Effect.fn("Vault.createBinary")((path, data) =>
      createNew("createBinary", path, (target) =>
        source.createBinary(target, data),
      ),
    ),
    ensureFolder: Effect.fn("Vault.ensureFolder")(function* (path) {
      const existing = source.getAbstractFileByPathInsensitive(path);
      if (existing instanceof TFolder) return;
      if (existing instanceof TFile)
        return yield* VaultFolderBlockedError.make({ path });
      yield* call("createFolder", path, () => source.createFolder(path));
    }, folderTurn.withPermits(1)),
    trash: Effect.fn("Vault.trash")((file, system) =>
      call("trash", file.path, () => source.trash(file, system)),
    ),
    getFileByPath: Effect.fn("Vault.getFileByPath")((path) =>
      Effect.sync(() => source.getFileByPath(path)),
    ),
    getFolderByPath: Effect.fn("Vault.getFolderByPath")((path) =>
      Effect.sync(() => source.getFolderByPath(path)),
    ),
    getAbstractFileByPath: Effect.fn("Vault.getAbstractFileByPath")((path) =>
      Effect.sync(() => source.getAbstractFileByPath(path)),
    ),
    underHeldParent: Effect.fn("Vault.underHeldParent")((path) =>
      Effect.sync(() => underHeldParent(path)),
    ),
    getAbstractFileByPathInsensitive: Effect.fn(
      "Vault.getAbstractFileByPathInsensitive",
    )((path) =>
      Effect.sync(() => source.getAbstractFileByPathInsensitive(path)),
    ),
    getMarkdownFiles: Effect.sync(() => source.getMarkdownFiles()).pipe(
      Effect.withSpan("Vault.getMarkdownFiles"),
    ),
    attachmentLocation: Effect.sync(() =>
      source.getConfig("attachmentFolderPath"),
    ),
    newLinkFormat: Effect.sync(() => source.getConfig("newLinkFormat")),
    changes: events.stream,
  });
});

export const layerVaultFrom = (source: VaultSource): Layer.Layer<Vault> =>
  Layer.effect(Vault, makeVault(source));

export const layerVault: Layer.Layer<Vault, never, ObsidianApp> = Layer.effect(
  Vault,
  Effect.gen(function* () {
    const app = yield* ObsidianApp;
    return yield* makeVault(app.vault);
  }),
);
