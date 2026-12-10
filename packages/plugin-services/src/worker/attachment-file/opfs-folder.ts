import type { StoreFile, StoreFolder } from "#core/attachment-file/layout.ts";
import { Effect, Option } from "effect";

import { storeFailed } from "./file-store.ts";

declare global {
  interface FileSystemFileHandle {
    /** Exists in a dedicated Worker only. */
    createSyncAccessHandle(): Promise<StoreFile>;
  }
}

const isNotFound = (error: unknown) =>
  error instanceof DOMException && error.name === "NotFoundError";

async function directoryAt(path: readonly string[]) {
  let directory = await navigator.storage.getDirectory();
  for (const name of path)
    directory = await directory.getDirectoryHandle(name, { create: true });
  return directory;
}

async function openFile(
  directory: FileSystemDirectoryHandle,
  name: string,
  create: boolean,
) {
  let handle: FileSystemFileHandle;
  try {
    handle = await directory.getFileHandle(name, { create });
  } catch (error) {
    if (isNotFound(error)) return Option.none();
    throw error;
  }
  return Option.some(await handle.createSyncAccessHandle());
}

async function removeEntry(directory: FileSystemDirectoryHandle, name: string) {
  try {
    await directory.removeEntry(name);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/** The store folder in OPFS, one directory handle per segment of `path`. */
export const opfsFolder = Effect.fnUntraced(function* (
  path: readonly string[],
) {
  const directory = yield* Effect.cached(
    Effect.tryPromise({ try: () => directoryAt(path), catch: storeFailed }),
  );
  const inDirectory = <A>(
    run: (directory: FileSystemDirectoryHandle) => Promise<A>,
  ) =>
    Effect.flatMap(directory, (opened) =>
      Effect.tryPromise({ try: () => run(opened), catch: storeFailed }),
    );
  const folder: StoreFolder = {
    names: inDirectory((opened) => Array.fromAsync(opened.keys())),
    open: (name, mode) =>
      inDirectory((opened) => openFile(opened, name, mode === "create")),
    remove: (name) => inDirectory((opened) => removeEntry(opened, name)),
  };
  return folder;
});
