import type { ReleasingSource } from "#/core/engine/engine.ts";
import type { RangedDocumentSource, WatchedSource } from "#/core/index.ts";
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

/** The size and modification time of the file on disk. */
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

function fetchedRanges(
  app: App,
  file: TFile,
  {
    opened,
    changedOnDisk,
  }: { readonly opened: OnDisk; readonly changedOnDisk: () => void },
): RangedDocumentSource {
  const { size } = opened;
  const run = limited(READS_AT_ONCE);
  const reloadOnce = once(changedOnDisk);
  const refusal = async (status: number): Promise<Error> => {
    const now = await app.vault.adapter.stat(file.path).catch(() => null);
    if (now?.size !== size || now.mtime !== opened.mtime) {
      reloadOnce();
      return changed(file);
    }
    return Object.assign(
      new Error(
        `The local server answered ${status} with no range of ${file.path}`,
      ),
      { reason: "failed" },
    );
  };
  return {
    kind: "ranged",
    key: file.path,
    name: file.name,
    size,
    read: (offset, length, signal) =>
      run(async () => {
        const response = await fetchRange(app.vault.getResourcePath(file), {
          offset,
          length,
          signal,
        });
        const range = response.headers.get("Content-Range");
        const total = range === null ? size : Number(range.split("/").at(-1));
        if (response.status !== 206 || total !== size) {
          await response.body?.cancel();
          throw await refusal(response.status);
        }
        const bytes = await bodyBytes(response, length);
        if (!bytes) throw await refusal(response.status);
        return bytes;
      }),
  };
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
 * read. Each source takes the size of the file on disk, which
 * Obsidian may not have seen yet after a change.
 */
export function vaultSource(
  app: App,
  file: TFile,
  servesRanges: () => Promise<boolean>,
): WatchedSource {
  const watch = (onChange: () => void) => {
    const ref = app.vault.on("modify", (modified) => {
      if (modified === file) onChange();
    });
    return () => app.vault.offref(ref);
  };
  const { adapter } = app.vault;
  if (!hasNode(adapter)) {
    const watchers = new Set<() => void>();
    const changedOnDisk = () => {
      for (const onChange of watchers) onChange();
    };
    const onDisk = async (signal: AbortSignal): Promise<OnDisk> => {
      signal.throwIfAborted();
      const path = file.path;
      const stat = await adapter.stat(path);
      signal.throwIfAborted();
      if (
        file.path !== path ||
        stat?.type !== "file" ||
        !Number.isSafeInteger(stat.size) ||
        stat.size < 0 ||
        !Number.isFinite(stat.mtime)
      )
        throw PdfLoadError.make({ reason: "unreadable" });
      return { path, size: stat.size, mtime: stat.mtime };
    };
    const admit = (disk: OnDisk, large: boolean) => {
      if (!large && disk.size >= WHOLE_READ_LIMIT)
        throw PdfLoadError.make({ reason: "too-large" });
    };
    const check = (before: OnDisk, after: OnDisk) => {
      if (
        before.path !== after.path ||
        before.size !== after.size ||
        before.mtime !== after.mtime
      ) {
        changedOnDisk();
        throw changed(file);
      }
    };
    // Obsidian's readBinary keeps reading even after a reload aborts its caller.
    const run = limited(1);
    const readWhole = (signal: AbortSignal, large: boolean, picked?: OnDisk) =>
      run(async () => {
        const opened = await onDisk(signal);
        admit(opened, large);
        if (picked) check(picked, opened);
        const bytes = await app.vault.readBinary(file);
        check(opened, await onDisk(signal));
        if (bytes.byteLength !== opened.size)
          throw PdfLoadError.make({ reason: "unreadable" });
        return new Uint8Array(bytes);
      });
    return {
      get key() {
        return file.path;
      },
      get name() {
        return file.name;
      },
      read: (signal) => readWhole(signal, false),
      watch: (onChange) => {
        watchers.add(onChange);
        const stop = watch(onChange);
        return () => {
          watchers.delete(onChange);
          stop();
        };
      },
      pick: async (signal, { large }) => {
        let opened = await onDisk(signal);
        if (opened.size >= RANGE_READ_FROM) {
          const ranged = await servesRanges();
          opened = await onDisk(signal);
          if (ranged && opened.size >= RANGE_READ_FROM)
            return fetchedRanges(app, file, { opened, changedOnDisk });
        }
        admit(opened, large);
        return {
          get key() {
            return file.path;
          },
          get name() {
            return file.name;
          },
          read: (signal) => readWhole(signal, large, opened),
          releaseWorkerOnClose: opened.size >= RANGE_READ_FROM,
        } satisfies ReleasingSource;
      },
    };
  }
  return {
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
    read: async (offset, length, signal) => {
      signal.throwIfAborted();
      const handle = await adapter.fsPromises.open(
        adapter.getFullPath(file.path),
        "r",
      );
      try {
        const { size, mtimeMs } = await handle.stat();
        if (
          size !== file.stat.size ||
          Math.round(mtimeMs) !== file.stat.mtime
        ) {
          // Obsidian has not seen the change yet. Its new stat reports `modify`, and the reader loads the file again.
          void adapter.reconcileInternalFile?.(file.path);
          throw changed(file);
        }
        const bytes = new Uint8Array(length);
        for (let at = 0; at < length;) {
          const { bytesRead } = await handle.read(
            bytes,
            at,
            length - at,
            offset + at,
          );
          if (bytesRead === 0) throw changed(file);
          at += bytesRead;
        }
        return bytes;
      } finally {
        await handle.close();
      }
    },
    watch,
  };
}
