import { Effect, Option } from "effect";

import { storeFailed } from "./file-store.ts";
import type { StoreFile, StoreFolder } from "./layout.ts";

declare global {
  interface FileSystemFileHandle {
    /** Exists in a dedicated Worker only. */
    createSyncAccessHandle(): Promise<StoreFile>;
    /** Android System WebView 109 and Safari 15.2 have it (MDN browser-compat-data). */
    move(destination: FileSystemDirectoryHandle, name: string): Promise<void>;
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
    crossWorkerLock: Effect.callback((resume) => {
      const held = Promise.withResolvers<void>();
      navigator.locks
        .request(`zotlit:${path.join("/")}`, () => {
          resume(Effect.succeed(Effect.sync(held.resolve)));
          return held.promise;
        })
        .catch((error: unknown) => resume(Effect.fail(storeFailed(error))));
    }),
    names: inDirectory((opened) => Array.fromAsync(opened.keys())),
    entries: inDirectory(async (opened) =>
      (await Array.fromAsync(opened.values()))
        .filter((handle) => handle instanceof FileSystemFileHandle)
        .map((handle) => ({
          name: handle.name,
          file: Effect.tryPromise({
            try: () => handle.getFile(),
            catch: storeFailed,
          }),
        })),
    ),
    open: (name, mode) =>
      inDirectory((opened) => openFile(opened, name, mode === "create")),
    remove: (name) => inDirectory((opened) => removeEntry(opened, name)),
    move: (from, to) =>
      inDirectory(async (opened) => {
        const handle = await opened.getFileHandle(from);
        await handle.move(opened, to);
      }),
  };
  return folder;
});
