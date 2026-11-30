import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";

import { cacheBytes, NO_CACHE, ZERO_SIZES } from "./replica-count-meter.ts";

import { REPLICA_FILE } from "#contract/web-worker.ts";

function watchFiles({ capi, wasm }: Sqlite3Static) {
  const sizes = { ...ZERO_SIZES };
  type File = "fileBytes" | "logBytes";
  const fileName = (pointer: number): File | undefined => {
    const path = wasm.cstrToJs(pointer);
    if (path === `/${REPLICA_FILE}`) return "fileBytes";
    if (path === `/${REPLICA_FILE}-journal`) return "logBytes";
  };
  const tracked = new Map<number, File>();
  const hooked = new Set<number>();
  const files = { open: 0, peak: 0 };
  const bytes = wasm.alloc(8);
  const vfs = new capi.sqlite3_vfs(capi.sqlite3_vfs_find("unix"));
  const open = wasm.functionEntry(
    (vfs as unknown as { $xOpen: number }).$xOpen,
  )!;
  const unlink = wasm.functionEntry(
    (vfs as unknown as { $xDelete: number }).$xDelete,
  )!;
  vfs.installMethod("xDelete", (v: number, name: number, sync: number) => {
    const rc = unlink(v, name, sync);
    const file = fileName(name);
    if (rc === 0 && file) sizes[file] = 0;
    return rc;
  });
  vfs.installMethod(
    "xOpen",
    (...args: [number, number, number, number, number]) => {
      const [, name, handle] = args;
      const rc = open(...args);
      tracked.delete(handle);
      if (rc !== 0) return rc;
      files.open++;
      files.peak = Math.max(files.peak, files.open);
      const file = fileName(name);
      if (file) tracked.set(handle, file);
      const pointer = new capi.sqlite3_file(handle).$pMethods;
      const methods = new capi.sqlite3_io_methods(pointer);
      const slots = methods as unknown as {
        $xWrite: number;
        $xTruncate: number;
        $xFileSize: number;
        $xClose: number;
      };
      const fileSize = wasm.functionEntry(slots.$xFileSize)!;
      const sample = (fd: number) => {
        const key = tracked.get(fd);
        if (!key || fileSize(fd, bytes) !== 0) return;
        sizes[key] = Number(wasm.peek64(bytes));
        const peak = key === "fileBytes" ? "peakFileBytes" : "peakLogBytes";
        sizes[peak] = Math.max(sizes[peak], sizes[key]);
      };
      sample(handle);
      if (!hooked.has(pointer)) {
        hooked.add(pointer);
        const write = wasm.functionEntry(slots.$xWrite)!;
        const truncate = wasm.functionEntry(slots.$xTruncate)!;
        const close = wasm.functionEntry(slots.$xClose)!;
        methods.installMethod("xClose", (fd: number) => {
          const status = close(fd);
          if (status === 0) files.open--;
          return status;
        });
        methods.installMethod(
          "xWrite",
          (...args: [number, number, number, bigint]) => {
            const [fd] = args;
            const status = write(...args);
            if (status === 0) sample(fd);
            return status;
          },
        );
        methods.installMethod("xTruncate", (fd: number, length: bigint) => {
          const status = truncate(fd, length);
          if (status === 0) sample(fd);
          return status;
        });
      }
      return rc;
    },
  );
  return {
    storage: (reset: boolean) => {
      if (reset) {
        sizes.peakFileBytes = sizes.fileBytes;
        sizes.peakLogBytes = sizes.logBytes;
      }
      return { ...sizes };
    },
    openFiles: (reset: boolean) => {
      if (reset) files.peak = files.open;
      return files.peak;
    },
  };
}

export function wasmCountProbe(sqlite: Sqlite3Static) {
  const { capi, wasm } = sqlite;
  const { storage, openFiles } = watchFiles(sqlite);
  const slot = wasm.alloc(8);
  let compiled = 0;
  let statements = 0;
  let db = 0;
  const open = capi.sqlite3_open_v2;
  capi.sqlite3_open_v2 = (...args) => {
    const rc = open(...args);
    if (!rc) db = wasm.peekPtr(args[1]);
    return rc;
  };
  const close = capi.sqlite3_close_v2;
  capi.sqlite3_close_v2 = (handle) => {
    db = 0;
    return close(handle);
  };
  const prepare = capi.sqlite3_prepare_v3.bind(capi);
  capi.sqlite3_prepare_v3 = ((...args: Parameters<typeof prepare>) => {
    const rc = prepare(...args);
    if (!rc && wasm.peekPtr(args[4])) compiled++;
    return rc;
  }) as typeof prepare;
  const step = capi.sqlite3_step;
  capi.sqlite3_step = (stmt) => {
    if (!capi.sqlite3_stmt_busy(stmt)) statements++;
    return step(stmt);
  };
  const status = (op: 8 | 9) => {
    if (!db) return 0;
    if (capi.sqlite3_db_status(db, op, slot, slot + 4, 0))
      throw new Error("Could not read SQLite cache status");
    return wasm.peek32(slot);
  };
  const pragma = (text: string) => {
    let value = 0;
    if (
      capi.sqlite3_exec(db, text, (row: unknown[]) => {
        value = Number(row[0]);
        return 0;
      }, 0, 0)
    )
      throw new Error(`Could not read ${text}`);
    return value;
  };
  return {
    storage,
    openFiles,
    cache: () => {
      if (!db) return NO_CACHE;
      const pageSize = pragma("pragma page_size");
      return {
        pageSize,
        cacheBytes: cacheBytes(pageSize, pragma("pragma cache_size")),
      };
    },
    counters: () => ({
      compiled,
      statements,
      misses: status(capi.SQLITE_DBSTATUS_CACHE_MISS),
      writes: status(capi.SQLITE_DBSTATUS_CACHE_WRITE),
      changes: db ? capi.sqlite3_total_changes(db) : 0,
    }),
  };
}
