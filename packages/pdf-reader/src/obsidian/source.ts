import type {
  RangedDocumentSource,
  WatchedSource,
  WholeDocumentSource,
} from "#/core/index.ts";
import type { NodeVaultAdapter } from "#/obsidian/private.ts";
import type { App, DataAdapter, TFile } from "obsidian";

import { PdfLoadError } from "#/core/engine/error.ts";
import { bodyBytes } from "#/obsidian/ranges.ts";

/**
 * On Obsidian Mobile, a PDF this large opens only by range, unless the
 * researcher chooses "Load anyway". A whole read holds the file in the page
 * and its worker, and iOS ends a page above its memory limit (1,536 MB on a
 * 3 GB iPhone, with about 350 MB in use before a PDF opens).
 */
export const WHOLE_READ_LIMIT = 200 * 1024 * 1024;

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

function fetchedRanges(
  app: App,
  file: TFile,
  size: number,
): RangedDocumentSource {
  return {
    kind: "ranged",
    key: file.path,
    name: file.name,
    size,
    read: async (offset, length, signal) => {
      const response = await fetch(app.vault.getResourcePath(file), {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
        cache: "no-store",
        signal,
      });
      const range = response.headers.get("Content-Range");
      const total = range === null ? size : Number(range.split("/").at(-1));
      if (response.status !== 206 || total !== size) {
        await response.body?.cancel();
        throw changed(file);
      }
      const bytes = await bodyBytes(response, length);
      if (!bytes) throw changed(file);
      return bytes;
    },
  };
}

/**
 * On desktop, each read takes one range of the file through Obsidian's Node
 * `fs`, so the renderer holds only the ranges that pdf.js asks for.
 *
 * Obsidian Mobile has no Node. There a PDF below `WHOLE_READ_LIMIT` is read
 * whole, as `readBinary` reads it. A larger one is read by range from the
 * file's resource URL when `servesRanges` finds that the app's local server
 * gives ranges. Otherwise the load fails as `too-large` until the reader asks
 * for a whole read.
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
    const whole: WholeDocumentSource = {
      get key() {
        return file.path;
      },
      get name() {
        return file.name;
      },
      read: async () => new Uint8Array(await app.vault.readBinary(file)),
    };
    return {
      get key() {
        return file.path;
      },
      get name() {
        return file.name;
      },
      read: (signal) => whole.read(signal),
      watch,
      pick: async (signal, { large }) => {
        const { size } = file.stat;
        if (size < WHOLE_READ_LIMIT) return whole;
        const ranged = await servesRanges();
        signal.throwIfAborted();
        if (ranged) return fetchedRanges(app, file, size);
        if (large) return whole;
        throw PdfLoadError.make({ reason: "too-large" });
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
