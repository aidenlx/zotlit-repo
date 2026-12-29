import type { DocumentBytes, ReleasingSource } from "#/core/engine/engine.ts";
import type {
  DocumentSource,
  RangedDocumentSource,
  WholeDocumentSource,
} from "#/core/index.ts";
import { md5 } from "@noble/hashes/legacy.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Cause, Effect, Exit, Semaphore } from "effect";
import type { App, TFile } from "obsidian";

import type {
  FileVersion,
  VaultFile,
} from "@zotlit/obsidian-kit/obsidian-vault-file.ts";
import {
  isVaultFileError,
  openVaultFile,
  sameVersion,
  WHOLE_READ_LIMIT,
} from "@zotlit/obsidian-kit/obsidian-vault-file.ts";

import { PdfLoadError } from "#/core/engine/error.ts";
import { storedMd5, storeMd5 } from "#/obsidian/md5s.ts";

function loadError(error: unknown): unknown {
  if (!isVaultFileError(error)) return error;
  const { reason } = error;
  return PdfLoadError.make({
    reason:
      reason === "changed" || reason === "too-large" ? reason : "unreadable",
    cause: error,
  });
}

function oneAtATime(): <T>(task: () => Promise<T>) => Promise<T> {
  const permits = Semaphore.makeUnsafe(1);
  return async (task) => {
    const exit = await Effect.runPromiseExit(
      permits.withPermits(1)(Effect.promise(task)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  };
}

const HASH_BYTES = 2 ** 20;

/** From this size, a reload that reads the file whole needs the memory of the PDF.js worker of the closed document. */
const RELEASE_WORKER_FROM = 200 * 1024 * 1024;

async function md5Of(
  size: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
  signal: AbortSignal,
): Promise<string> {
  const hash = md5.create();
  for (let at = 0; at < size; at += HASH_BYTES) {
    hash.update(await read(at, Math.min(HASH_BYTES, size - at)));
    signal.throwIfAborted();
  }
  return bytesToHex(hash.digest());
}

type Watcher = (reason?: "changed") => void;

type VaultSource = WholeDocumentSource &
  Pick<DocumentBytes, "copyWhole"> & {
    watch(onChange: Watcher): () => void;
    pick(
      signal: AbortSignal,
      options: { readonly large: boolean },
    ): Promise<DocumentSource & DocumentBytes>;
  };

interface VaultReads {
  readonly app: App;
  readonly file: TFile;
  readonly runWhole: ReturnType<typeof oneAtATime>;
  readonly changedOnDisk: () => void;
  readonly warn: (disk: FileVersion) => never;
}

function vaultHandle(
  { app, file, runWhole, changedOnDisk, warn }: VaultReads,
  opened: VaultFile,
  consent?: FileVersion,
) {
  const { path, size } = opened;
  let ended = false;
  const changed = (): never => {
    if (!ended) {
      ended = true;
      changedOnDisk();
    }
    throw PdfLoadError.make({ reason: "changed" });
  };
  const check = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (ended || file.path !== path) changed();
  };
  const pinned = async (
    signal: AbortSignal,
    read: () => Promise<Uint8Array>,
  ) => {
    check(signal);
    const bytes = await read().catch((error: unknown) => {
      if (isVaultFileError(error)) {
        if (error.reason === "changed") changed();
        if (error.disk) warn(error.disk);
      }
      throw loadError(error);
    });
    check(signal);
    return bytes;
  };

  // Each open file needs permission to hold WHOLE_READ_LIMIT bytes, including
  // ranges and copies. The MD5 keeps no range that it reads, so its ranges are
  // free of this limit. Reserve before I/O so concurrent ranges share it.
  const approved = consent !== undefined && sameVersion(opened, consent);
  let used = 0;
  const allowed = (length: number) =>
    approved || used + length < WHOLE_READ_LIMIT;
  const reserve = (length: number) => {
    if (!allowed(length)) warn(opened);
    used += length;
  };
  const readWhole = (signal: AbortSignal, from?: () => Promise<Uint8Array>) =>
    runWhole(() =>
      pinned(signal, () => {
        reserve(size);
        return opened.readWhole(signal, { large: approved, from });
      }),
    );
  const known = storedMd5(app, opened);
  const handle = {
    ...(known === undefined ? {} : { md5: known }),
    key: path,
    name: file.name,
    copyWhole: (signal: AbortSignal, copy: () => Promise<Uint8Array>) => {
      // PDF.js must fill any missing ranges before it can return the copy.
      const missing = Math.max(0, size - used);
      return allowed(size + missing)
        ? readWhole(signal, copy)
        : Promise.resolve(null);
    },
  };
  const storing = async (read: Promise<string>) => {
    const found = await read;
    storeMd5(app, opened, found);
    return found;
  };
  const whole = (): ReleasingSource & DocumentBytes => {
    if (!allowed(size)) warn(opened);
    return {
      ...handle,
      // On iOS each read of the file gives all of it at once, so the MD5 takes the bytes that PDF.js holds.
      readMd5: (signal, readHeld) => storing(md5Of(size, readHeld, signal)),
      releaseWorkerOnClose: size >= RELEASE_WORKER_FROM,
      read: (signal) => readWhole(signal),
    };
  };
  const ranged = (
    readRange: NonNullable<VaultFile["readRange"]>,
  ): RangedDocumentSource & DocumentBytes => ({
    ...handle,
    readMd5: (signal) =>
      storing(
        md5Of(
          size,
          (offset, length) =>
            pinned(signal, () => readRange(offset, length, signal)),
          signal,
        ),
      ),
    kind: "ranged",
    size,
    read: (offset, length, signal) =>
      length === size
        ? readWhole(signal)
        : pinned(signal, () => {
            reserve(length);
            return readRange(offset, length, signal);
          }),
  });
  return opened.readRange ? ranged(opened.readRange) : whole();
}

/**
 * Each load picks how it reads the file. A file that only a whole read of
 * `WHOLE_READ_LIMIT` or more can give fails as `too-large` until the reader
 * asks for that read.
 */
export function vaultSource(app: App, file: TFile, probe: string): VaultSource {
  const watchers = new Set<Watcher>();
  const changedOnDisk = () => {
    for (const onChange of watchers) onChange("changed");
  };
  let warned: FileVersion | undefined;
  const warn = (disk: FileVersion): never => {
    warned = disk;
    throw PdfLoadError.make({ reason: "too-large" });
  };
  // A whole read goes on after a reload aborts its caller.
  const reads = { app, file, runWhole: oneAtATime(), changedOnDisk, warn };
  const watch = (onChange: Watcher) => {
    watchers.add(onChange);
    const modified = app.vault.on("modify", (item) => {
      if (item === file) onChange();
    });
    const renamed = app.vault.on("rename", (item) => {
      if (item === file) onChange("changed");
    });
    return () => {
      watchers.delete(onChange);
      app.vault.offref(modified);
      app.vault.offref(renamed);
    };
  };
  const pick: VaultSource["pick"] = async (signal, { large }) => {
    const { path } = file;
    const opened = await openVaultFile(app, path, { signal, probe }).catch(
      (error: unknown) => {
        throw loadError(error);
      },
    );
    if (file.path !== path) {
      changedOnDisk();
      throw PdfLoadError.make({ reason: "changed" });
    }
    return vaultHandle(reads, opened, large ? warned : undefined);
  };
  return {
    watch,
    pick,
    copyWhole: async () => null,
    get key() {
      return file.path;
    },
    get name() {
      return file.name;
    },
    read: async (signal) => {
      const picked = await pick(signal, { large: false });
      return picked.kind === "ranged"
        ? picked.read(0, picked.size, signal)
        : picked.read(signal);
    },
  };
}
