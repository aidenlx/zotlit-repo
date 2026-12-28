import type { DocumentBytes, ReleasingSource } from "#/core/engine/engine.ts";
import type { DocumentSource, RangedDocumentSource } from "#/core/index.ts";
import type { NodeVaultAdapter } from "#/obsidian/private.ts";
import { md5 } from "@noble/hashes/legacy.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Cause, Effect, Exit, Semaphore } from "effect";
import type { App, DataAdapter, TFile } from "obsidian";

import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";

import { PdfLoadError } from "#/core/engine/error.ts";
import { bodyBytes, fetchRange } from "#/obsidian/ranges.ts";

/**
 * On Obsidian Mobile, a PDF this large is read by range when the app's local
 * server gives ranges, as on Android: the page then holds only the parts that
 * pdf.js asks for.
 */
export const RANGE_READ_FROM = 200 * 1024 * 1024;

/**
 * Each open file needs permission to read this many bytes, including ranges
 * and copies. The MD5 keeps no range that it reads, so its ranges are free of
 * this limit. On iOS a whole read holds about twice the file in the page, and iOS ends a page above its memory limit (1,536 MB
 * on a 3 GB iPhone). On an iPhone SE, this reader and Obsidian's own PDF view
 * both opened a 419 MB (399.8 MiB) book, and both lost the page on a 625 MB
 * one.
 */
export const WHOLE_READ_LIMIT = 400 * 1024 * 1024;

const hasNode = (adapter: DataAdapter): adapter is NodeVaultAdapter =>
  "fsPromises" in adapter &&
  typeof adapter.fsPromises === "object" &&
  adapter.fsPromises !== null &&
  "getFullPath" in adapter &&
  typeof adapter.getFullPath === "function";

/**
 * The range reads of one source that run at once. On Android each answer
 * streams the rest of the file until its read cancels it, and pdf.js asks for
 * the object of each page after the first page shows: hundreds of reads at
 * once raised the memory of the page during that scan.
 */
const READS_AT_ONCE = 4;

function limited(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  const permits = Semaphore.makeUnsafe(limit);
  return async (task) => {
    const exit = await Effect.runPromiseExit(
      permits.withPermits(1)(Effect.promise(task)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  };
}

interface OnDisk {
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
}

function sameFile(a: OnDisk, b: OnDisk): boolean {
  return a.path === b.path && a.size === b.size && a.mtime === b.mtime;
}

async function onDisk(
  adapter: DataAdapter,
  path: string,
  signal: AbortSignal,
): Promise<OnDisk> {
  signal.throwIfAborted();
  const stat = await adapter.stat(path).catch((cause: unknown) => {
    throw PdfLoadError.make({ reason: "unreadable", cause });
  });
  signal.throwIfAborted();
  if (
    stat?.type !== "file" ||
    !Number.isSafeInteger(stat.size) ||
    stat.size < 0 ||
    !Number.isFinite(stat.mtime)
  )
    throw PdfLoadError.make({ reason: "unreadable" });
  return { path, size: stat.size, mtime: stat.mtime };
}

const HASH_BYTES = 2 ** 20;

async function md5Of(
  source: DocumentSource,
  signal: AbortSignal,
): Promise<string> {
  const hash = md5.create();
  if (source.kind === "ranged") {
    const { size } = source;
    for (let at = 0; at < size; at += HASH_BYTES)
      hash.update(
        await source.read(at, Math.min(HASH_BYTES, size - at), signal),
      );
  } else {
    const bytes = await source.read(signal);
    for (let at = 0; at < bytes.length; at += HASH_BYTES) {
      signal.throwIfAborted();
      hash.update(bytes.subarray(at, at + HASH_BYTES));
      await yieldToMain();
    }
  }
  return bytesToHex(hash.digest());
}

type Watcher = (reason?: "changed") => void;

type VaultSource = DocumentSource &
  DocumentBytes & {
    readMd5(signal: AbortSignal): Promise<string>;
    readonly readsMd5Ahead: boolean;
    watch(onChange: Watcher): () => void;
    pick(
      signal: AbortSignal,
      options: { readonly large: boolean },
    ): Promise<DocumentSource & DocumentBytes>;
  };

function desktopRead(
  adapter: NodeVaultAdapter,
  opened: OnDisk,
  {
    check,
    changed,
  }: {
    readonly check: (signal: AbortSignal, disk?: OnDisk) => void;
    readonly changed: () => never;
  },
): RangedDocumentSource["read"] {
  const { path } = opened;
  return async (offset, length, signal) => {
    check(signal);
    const handle = await adapter.fsPromises.open(
      adapter.getFullPath(path),
      "r",
    );
    try {
      const checkDescriptor = async () => {
        const { size, mtimeMs } = await handle.stat();
        const disk = { path, size, mtime: Math.round(mtimeMs) };
        if (!sameFile(opened, disk)) void adapter.reconcileInternalFile?.(path);
        check(signal, disk);
      };
      await checkDescriptor();
      check(signal);
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length;) {
        check(signal);
        const { bytesRead } = await handle.read(
          bytes,
          at,
          length - at,
          offset + at,
        );
        if (bytesRead <= 0 || bytesRead > length - at) changed();
        at += bytesRead;
      }
      await checkDescriptor();
      return bytes;
    } finally {
      await handle.close();
    }
  };
}

async function mobileRange(
  url: string,
  {
    offset,
    length,
    size,
    signal,
  }: {
    readonly offset: number;
    readonly length: number;
    readonly size: number;
    readonly signal: AbortSignal;
  },
) {
  const response = await fetchRange(url, { offset, length, signal });
  const expected = `bytes ${offset}-${offset + length - 1}/${size}`;
  if (
    response.status !== 206 ||
    response.headers.get("Content-Range")?.trim() !== expected
  ) {
    await response.body?.cancel();
    return { status: response.status, bytes: null };
  }
  return { status: response.status, bytes: await bodyBytes(response, length) };
}

interface VaultReads {
  readonly app: App;
  readonly file: TFile;
  readonly runWhole: ReturnType<typeof limited>;
  readonly changedOnDisk: () => void;
  readonly warn: (disk: OnDisk) => never;
}

function vaultHandle(
  { app, file, runWhole, changedOnDisk, warn }: VaultReads,
  opened: OnDisk,
  consent?: OnDisk,
) {
  const { path, size } = opened;
  const { adapter } = app.vault;
  let ended = false;
  const changed = (): never => {
    if (!ended) {
      ended = true;
      changedOnDisk();
    }
    throw PdfLoadError.make({ reason: "changed" });
  };
  const inspect = (signal: AbortSignal) => onDisk(adapter, path, signal);
  const checkPath = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (file.path !== path) changed();
  };
  const check = (signal: AbortSignal, disk = opened) => {
    checkPath(signal);
    if (ended || !sameFile(opened, disk)) changed();
  };

  // Reserve before I/O so concurrent ranges share the same limit.
  const approved = consent !== undefined && sameFile(opened, consent);
  let used = 0;
  const allowed = (length: number) =>
    approved || used + length < WHOLE_READ_LIMIT;
  const reserve = (length: number) => {
    if (!allowed(length)) warn(opened);
    used += length;
  };
  const readWhole = (signal: AbortSignal, read: () => Promise<Uint8Array>) =>
    runWhole(async () => {
      checkPath(signal);
      const disk = await inspect(signal);
      checkPath(signal);
      if (disk.size >= WHOLE_READ_LIMIT && !approved) warn(disk);
      check(signal, disk);
      reserve(size);
      const bytes = await read();
      check(signal, await inspect(signal));
      if (bytes.byteLength !== size)
        throw PdfLoadError.make({ reason: "unreadable" });
      return bytes;
    });
  const handle = {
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
  const whole = (): ReleasingSource & DocumentBytes => {
    if (!allowed(size)) warn(opened);
    return {
      ...handle,
      releaseWorkerOnClose: size >= RANGE_READ_FROM,
      read: (signal) =>
        readWhole(
          signal,
          async () => new Uint8Array(await app.vault.readBinary(file)),
        ),
    };
  };
  const ranged = (): RangedDocumentSource & DocumentBytes => {
    const run = limited(READS_AT_ONCE);
    const fetch: RangedDocumentSource["read"] = (offset, length, signal) =>
      run(async () => {
        check(signal, await inspect(signal));
        const { bytes, status } = await mobileRange(
          app.vault.getResourcePath(file),
          { offset, length, size, signal },
        );
        check(signal, await inspect(signal));
        if (!bytes)
          throw Object.assign(
            new Error(
              `The local server answered ${status} with no range of ${path}`,
            ),
            { reason: "failed" },
          );
        return bytes;
      });
    const read = hasNode(adapter)
      ? desktopRead(adapter, opened, { check, changed })
      : fetch;
    return {
      ...handle,
      kind: "ranged",
      size,
      read: async (offset, length, signal) => {
        check(signal);
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(length) ||
          offset < 0 ||
          length <= 0 ||
          offset + length > size
        )
          changed();
        if (length === size)
          return readWhole(signal, () => read(offset, length, signal));
        reserve(length);
        const bytes = await read(offset, length, signal);
        check(signal);
        return bytes;
      },
    };
  };
  return { whole, ranged };
}

/**
 * On desktop, each read takes one range of the file through Obsidian's Node
 * `fs`, so the renderer holds only the ranges that pdf.js asks for.
 *
 * Obsidian Mobile has no Node. There a PDF below `RANGE_READ_FROM` is read
 * whole, as `readBinary` reads it. A larger one is read by range from the
 * file's resource URL when `servesRanges` finds that the app's local server
 * gives ranges. Otherwise it is read whole below `WHOLE_READ_LIMIT`, and
 * above it the load fails as `too-large` until the reader asks for a whole
 * read. After a change on disk, Obsidian's `TFile.stat` can still report
 * the previous file size.
 */
export function vaultSource(
  app: App,
  file: TFile,
  servesRanges: () => Promise<boolean>,
): VaultSource {
  const { adapter } = app.vault;
  const watchers = new Set<Watcher>();
  const changedOnDisk = () => {
    for (const onChange of watchers) onChange("changed");
  };
  let warned: OnDisk | undefined;
  const warn = (disk: OnDisk): never => {
    warned = disk;
    throw PdfLoadError.make({ reason: "too-large" });
  };
  // Obsidian's readBinary keeps reading even after a reload aborts its caller.
  const reads = { app, file, runWhole: limited(1), changedOnDisk, warn };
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
  const choose = async (signal: AbortSignal) => {
    const path = file.path;
    let disk = await onDisk(adapter, path, signal);
    let ranged = hasNode(adapter);
    if (!ranged && disk.size >= RANGE_READ_FROM) {
      ranged = await servesRanges();
      disk = await onDisk(adapter, path, signal);
      ranged = ranged && disk.size >= RANGE_READ_FROM;
    }
    signal.throwIfAborted();
    if (file.path !== path) {
      changedOnDisk();
      throw PdfLoadError.make({ reason: "changed" });
    }
    return { disk, ranged };
  };
  const pick: VaultSource["pick"] = async (signal, { large }) => {
    const { disk, ranged } = await choose(signal);
    const handle = vaultHandle(reads, disk, large ? warned : undefined);
    return ranged ? handle.ranged() : handle.whole();
  };
  const readMd5 = async (signal: AbortSignal) => {
    const { disk, ranged } = await choose(signal);
    const unlimited = ranged ? disk : undefined;
    const handle = vaultHandle(reads, disk, unlimited);
    return md5Of(ranged ? handle.ranged() : handle.whole(), signal);
  };
  let direct:
    | { disk: OnDisk; handle: ReturnType<typeof vaultHandle> }
    | undefined;
  const directHandle = (disk: OnDisk) => {
    if (!direct || !sameFile(direct.disk, disk))
      direct = { disk, handle: vaultHandle(reads, disk) };
    return direct.handle;
  };
  const source = {
    watch,
    pick,
    copyWhole: async () => null,
    readMd5,
  };
  if (hasNode(adapter))
    return {
      ...source,
      readsMd5Ahead: true,
      kind: "ranged",
      get key() {
        return file.path;
      },
      get name() {
        return file.name;
      },
      get size() {
        return file.stat.size;
      },
      read: (offset, length, signal) => {
        const disk = {
          path: file.path,
          size: file.stat.size,
          mtime: file.stat.mtime,
        };
        return directHandle(disk).ranged().read(offset, length, signal);
      },
    };
  return {
    ...source,
    // A second whole read beside a large open file can end the page on iOS.
    get readsMd5Ahead() {
      return file.stat.size < RANGE_READ_FROM;
    },
    get key() {
      return file.path;
    },
    get name() {
      return file.name;
    },
    read: async (signal) => {
      const disk = await onDisk(adapter, file.path, signal);
      return directHandle(disk).whole().read(signal);
    },
  };
}
