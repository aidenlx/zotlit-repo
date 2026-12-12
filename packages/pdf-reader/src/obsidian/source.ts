import type { WatchedSource } from "#/core/index.ts";
import type { NodeVaultAdapter } from "#/obsidian/private.ts";
import type { App, DataAdapter, TFile } from "obsidian";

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
 * On desktop, each read takes one range of the file through Obsidian's Node
 * `fs`, so the renderer holds only the ranges that pdf.js asks for. Obsidian
 * Mobile has no Node, so there the source reads the whole file.
 */
export function vaultSource(app: App, file: TFile): WatchedSource {
  const watch = (onChange: () => void) => {
    const ref = app.vault.on("modify", (modified) => {
      if (modified === file) onChange();
    });
    return () => app.vault.offref(ref);
  };
  const { adapter } = app.vault;
  if (!hasNode(adapter))
    return {
      get key() {
        return file.path;
      },
      get name() {
        return file.name;
      },
      read: async () => new Uint8Array(await app.vault.readBinary(file)),
      watch,
    };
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
