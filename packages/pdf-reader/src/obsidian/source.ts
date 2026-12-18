import type { DocumentBytes, ReleasingSource } from "#/core/engine/engine.ts";
import type { DocumentSource, RangedDocumentSource } from "#/core/index.ts";
import type { NodeVaultAdapter } from "#/obsidian/private.ts";
import { Cause, Effect, Exit, Semaphore } from "effect";
import type { App, DataAdapter, TFile } from "obsidian";

import { PdfLoadError } from "#/core/engine/error.ts";
import { bodyBytes, fetchRange } from "#/obsidian/ranges.ts";

/**
 * On Obsidian Mobile, a PDF this large is read by range when the app's local
 * server gives ranges, as on Android: the page then holds only the parts that
 * pdf.js asks for.
 */
export const RANGE_READ_FROM = 200 * 1024 * 1024;

/**
 * On Obsidian Mobile with no ranges, as on iOS, a PDF this large opens only
 * when the researcher chooses "Load anyway". A whole read holds about twice
 * the file in the page, and iOS ends a page above its memory limit (1,536 MB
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

function changed(file: TFile): Error {
  return Object.assign(new Error(`${file.path} changed on disk`), {
    reason: "changed",
  });
}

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

function once(run: () => void): () => void {
  let ran = false;
  return () => {
    if (!ran) run();
    ran = true;
  };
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

type VaultSource = DocumentSource &
  DocumentBytes & {
    watch(onChange: () => void): () => void;
    pick(
      signal: AbortSignal,
      options: { readonly large: boolean },
    ): Promise<DocumentSource & DocumentBytes>;
  };

function desktopRead(
  adapter: NodeVaultAdapter,
  file: TFile,
  opened: OnDisk,
): RangedDocumentSource["read"] {
  const { path, size, mtime } = opened;
  return async (offset, length, signal) => {
    signal.throwIfAborted();
    if (file.path !== path) throw changed(file);
    const handle = await adapter.fsPromises.open(
      adapter.getFullPath(path),
      "r",
    );
    try {
      const check = async () => {
        const now = await handle.stat();
        signal.throwIfAborted();
        if (
          file.path !== path ||
          now.size !== size ||
          Math.round(now.mtimeMs) !== mtime
        ) {
          void adapter.reconcileInternalFile?.(file.path);
          throw changed(file);
        }
      };
      await check();
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length;) {
        const { bytesRead } = await handle.read(
          bytes,
          at,
          length - at,
          offset + at,
        );
        if (bytesRead <= 0 || bytesRead > length - at) throw changed(file);
        at += bytesRead;
      }
      await check();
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
}

function vaultHandle(
  { app, file, runWhole, changedOnDisk }: VaultReads,
  opened: OnDisk,
  large: boolean,
) {
  const { path, size } = opened;
  const { adapter } = app.vault;
  const reload = once(changedOnDisk);
  const inspect = (signal: AbortSignal) => onDisk(adapter, path, signal);
  const check = (signal: AbortSignal, disk = opened) => {
    signal.throwIfAborted();
    if (file.path !== path || !sameFile(opened, disk)) {
      reload();
      throw changed(file);
    }
  };
  const allowed = (disk: OnDisk) => large || disk.size < WHOLE_READ_LIMIT;
  const admit = (disk: OnDisk) => {
    if (!allowed(disk)) throw PdfLoadError.make({ reason: "too-large" });
  };
  const readWhole = (signal: AbortSignal, read: () => Promise<Uint8Array>) =>
    runWhole(async () => {
      check(signal);
      const disk = await inspect(signal);
      admit(disk);
      check(signal, disk);
      const bytes = await read();
      check(signal, await inspect(signal));
      if (bytes.byteLength !== size)
        throw PdfLoadError.make({ reason: "unreadable" });
      return bytes;
    });
  const handle = {
    key: path,
    name: file.name,
    copyWhole: (signal: AbortSignal, copy: () => Promise<Uint8Array>) =>
      allowed(opened) ? readWhole(signal, copy) : Promise.resolve(null),
  };
  const whole = (): ReleasingSource & DocumentBytes => {
    admit(opened);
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
        check(signal);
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
    const read = hasNode(adapter) ? desktopRead(adapter, file, opened) : fetch;
    return {
      ...handle,
      kind: "ranged",
      size,
      read: (offset, length, signal) => {
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(length) ||
          offset < 0 ||
          length <= 0 ||
          offset + length > size
        )
          return Promise.reject(changed(file));
        if (length === size)
          return readWhole(signal, () => read(offset, length, signal));
        return read(offset, length, signal);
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
  const watchers = new Set<() => void>();
  const changedOnDisk = () => {
    for (const onChange of watchers) onChange();
  };
  // Obsidian's readBinary keeps reading even after a reload aborts its caller.
  const reads = { app, file, runWhole: limited(1), changedOnDisk };
  let warned: OnDisk | undefined;
  const watch = (onChange: () => void) => {
    watchers.add(onChange);
    const ref = app.vault.on("modify", (modified) => {
      if (modified === file) onChange();
    });
    return () => {
      watchers.delete(onChange);
      app.vault.offref(ref);
    };
  };
  const pick: VaultSource["pick"] = async (signal, { large }) => {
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
      throw changed(file);
    }
    const consent = large && (!warned || sameFile(warned, disk));
    const handle = vaultHandle(reads, disk, consent);
    if (ranged) return handle.ranged();
    if (disk.size >= WHOLE_READ_LIMIT) warned = disk;
    return handle.whole();
  };
  const source = {
    watch,
    pick,
    copyWhole: async () => null,
  };
  if (hasNode(adapter))
    return {
      ...source,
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
        return vaultHandle(reads, disk, false)
          .ranged()
          .read(offset, length, signal);
      },
    };
  return {
    ...source,
    get key() {
      return file.path;
    },
    get name() {
      return file.name;
    },
    read: async (signal) => {
      const disk = await onDisk(adapter, file.path, signal);
      return vaultHandle(reads, disk, false).whole().read(signal);
    },
  };
}
