import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";

import { cacheBytes, NO_CACHE, ZERO_SIZES } from "./replica-count-meter.ts";

import { REPLICA_FILES } from "#contract/web-worker.ts";

type File = "fileBytes" | "logBytes";

const WATCHED = new Map<string, File>(
  REPLICA_FILES.flatMap((file) => [
    [`/${file}`, "fileBytes"],
    [`/${file}-journal`, "logBytes"],
  ]),
);

function watchFiles({ capi, wasm }: Sqlite3Static) {
  const sizes = { ...ZERO_SIZES };
  const each = new Map<string, number>();
  const total = (kind: File) => {
    let bytes = 0;
    for (const [path, size] of each)
      if (WATCHED.get(path) === kind) bytes += size;
    return bytes;
  };
  const record = (path: string, size: number) => {
    each.set(path, size);
    for (const kind of ["fileBytes", "logBytes"] as const) {
      sizes[kind] = total(kind);
      const peak = kind === "fileBytes" ? "peakFileBytes" : "peakLogBytes";
      sizes[peak] = Math.max(sizes[peak], sizes[kind]);
    }
  };
  const fileName = (pointer: number): string | undefined => {
    const path = wasm.cstrToJs(pointer);
    return path !== null && WATCHED.has(path) ? path : undefined;
  };
  const tracked = new Map<number, string>();
  const hooked = new Set<number>();
  const files = { open: 0, peak: 0 };
  const bytes = wasm.alloc(8);
  const vfs = new capi.sqlite3_vfs(capi.sqlite3_vfs_find("unix"));
  const open = wasm.functionEntry(
    (vfs as unknown as { $xOpen: number }).$xOpen,
  )!;
  for (const removing of new Set([
    capi.sqlite3_vfs_find("unix"),
    capi.sqlite3_vfs_find(null),
  ])) {
    const deletes = new capi.sqlite3_vfs(removing);
    const unlink = wasm.functionEntry(
      (deletes as unknown as { $xDelete: number }).$xDelete,
    )!;
    deletes.installMethod(
      "xDelete",
      (v: number, name: number, sync: number) => {
        const rc = unlink(v, name, sync);
        const file = fileName(name);
        if (rc === 0 && file) record(file, 0);
        return rc;
      },
    );
  }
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
        const path = tracked.get(fd);
        if (!path || fileSize(fd, bytes) !== 0) return;
        record(path, Number(wasm.peek64(bytes)));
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
  const live: number[] = [];
  const retired = { misses: 0, writes: 0, changes: 0 };
  const latest = () => live.at(-1) ?? 0;
  const open = capi.sqlite3_open_v2;
  capi.sqlite3_open_v2 = (...args) => {
    const rc = open(...args);
    if (!rc) live.push(wasm.peekPtr(args[1]));
    return rc;
  };
  const close = capi.sqlite3_close_v2;
  capi.sqlite3_close_v2 = (handle) => {
    const at = live.indexOf(Number(handle));
    if (at >= 0) {
      const ended = countsOf(live[at]!);
      retired.misses += ended.misses;
      retired.writes += ended.writes;
      retired.changes += ended.changes;
      live.splice(at, 1);
    }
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
  const status = (db: number, op: 8 | 9) => {
    if (capi.sqlite3_db_status(db, op, slot, slot + 4, 0))
      throw new Error("Could not read SQLite cache status");
    return wasm.peek32(slot);
  };
  function countsOf(db: number) {
    return {
      misses: status(db, capi.SQLITE_DBSTATUS_CACHE_MISS),
      writes: status(db, capi.SQLITE_DBSTATUS_CACHE_WRITE),
      changes: capi.sqlite3_total_changes(db),
    };
  }
  const pragma = (text: string) => {
    let value = 0;
    if (
      capi.sqlite3_exec(latest(), text, (row: unknown[]) => {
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
      if (!latest()) return NO_CACHE;
      const pageSize = pragma("pragma page_size");
      return {
        pageSize,
        cacheBytes: cacheBytes(pageSize, pragma("pragma cache_size")),
      };
    },
    counters: () => {
      const sum = { ...retired };
      for (const db of live) {
        const counts = countsOf(db);
        sum.misses += counts.misses;
        sum.writes += counts.writes;
        sum.changes += counts.changes;
      }
      return { compiled, statements, ...sum };
    },
  };
}
