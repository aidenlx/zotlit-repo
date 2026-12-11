import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";

const SHARED = 1;
const RESERVED = 2;
const PENDING = 3;
const EXCLUSIVE = 4;

interface MemoryFile {
  bytes: Uint8Array;
  size: number;
  readers: number;
  writer: Handle | undefined;
}

interface Handle {
  readonly name: string;
  readonly file: MemoryFile;
  readonly deleteOnClose: boolean;
  lock: number;
}

export const MEMORY_VFS = "workerd-memory";

export function installMemoryVfs(sqlite3: Sqlite3Static): string {
  const { capi, wasm } = sqlite3;
  const files = new Map<string, MemoryFile>();
  const handles = new Map<number, Handle>();
  let temporary = 0;
  const nameAt = (pointer: number) =>
    (pointer === 0 ? null : wasm.cstrToJs(pointer)) ?? `temporary-${++temporary}`;
  const handle = (pointer: number) => handles.get(pointer)!;

  const unlock = (open: Handle, level: number) => {
    if (open.lock >= RESERVED && level < RESERVED) open.file.writer = undefined;
    if (open.lock >= SHARED && level < SHARED) open.file.readers--;
    open.lock = level;
  };

  const io = new capi.sqlite3_io_methods();
  const vfs = new capi.sqlite3_vfs();
  vfs.$iVersion = 1;
  vfs.$szOsFile = capi.sqlite3_file.prototype.structInfo.sizeof;
  vfs.$mxPathname = 512;

  sqlite3.vfs.installVfs({
    io: {
      struct: io,
      methods: {
        xClose(file) {
          const open = handle(file);
          unlock(open, 0);
          handles.delete(file);
          if (open.deleteOnClose) files.delete(open.name);
          return 0;
        },
        xRead(file, buffer, amount, offset) {
          const { file: data } = handle(file);
          const start = Number(offset);
          const read = Math.max(0, Math.min(amount, data.size - start));
          const target = wasm.heap8u().subarray(buffer, buffer + amount);
          target.set(data.bytes.subarray(start, start + read));
          target.fill(0, read);
          return read < amount ? capi.SQLITE_IOERR_SHORT_READ : 0;
        },
        xWrite(file, buffer, amount, offset) {
          const { file: data } = handle(file);
          const start = Number(offset);
          const end = start + amount;
          if (end > data.bytes.length) {
            const grown = new Uint8Array(Math.max(end, data.bytes.length * 2));
            grown.set(data.bytes.subarray(0, data.size));
            data.bytes = grown;
          }
          data.bytes.set(wasm.heap8u().subarray(buffer, buffer + amount), start);
          data.size = Math.max(data.size, end);
          return 0;
        },
        xTruncate(file, size) {
          const { file: data } = handle(file);
          data.size = Math.min(data.size, Number(size));
          return 0;
        },
        xSync: () => 0,
        xFileSize(file, out) {
          wasm.poke64(out, BigInt(handle(file).file.size));
          return 0;
        },
        xLock(file, level) {
          const open = handle(file);
          const { file: data } = open;
          if (open.lock >= level) return 0;
          if (level === SHARED) {
            if (data.writer && data.writer.lock >= PENDING) return capi.SQLITE_BUSY;
            data.readers++;
            open.lock = SHARED;
            return 0;
          }
          if (data.writer && data.writer !== open) return capi.SQLITE_BUSY;
          data.writer = open;
          if (level === EXCLUSIVE && data.readers > 1) {
            open.lock = PENDING;
            return capi.SQLITE_BUSY;
          }
          open.lock = level;
          return 0;
        },
        xUnlock(file, level) {
          unlock(handle(file), level);
          return 0;
        },
        xCheckReservedLock(file, out) {
          wasm.poke32(out, handle(file).file.writer ? 1 : 0);
          return 0;
        },
        xFileControl: () => capi.SQLITE_NOTFOUND,
        xDeviceCharacteristics: () => 0,
      },
    },
    vfs: {
      struct: vfs,
      name: MEMORY_VFS,
      methods: {
        xOpen(_vfs, name, file, flags, outFlags) {
          const path = nameAt(name);
          let data = files.get(path);
          if (!data) {
            if ((flags & capi.SQLITE_OPEN_CREATE) === 0)
              return capi.SQLITE_CANTOPEN;
            data = { bytes: new Uint8Array(0), size: 0, readers: 0, writer: undefined };
            files.set(path, data);
          }
          handles.set(file, {
            name: path,
            file: data,
            deleteOnClose: (flags & capi.SQLITE_OPEN_DELETEONCLOSE) !== 0,
            lock: 0,
          });
          const opened = new capi.sqlite3_file(file);
          opened.$pMethods = io.pointer;
          opened.dispose();
          if (outFlags !== 0) wasm.poke32(outFlags, flags);
          return 0;
        },
        xDelete(_vfs, name) {
          files.delete(nameAt(name));
          return 0;
        },
        xAccess(_vfs, name, _flags, out) {
          wasm.poke32(out, files.has(nameAt(name)) ? 1 : 0);
          return 0;
        },
        xFullPathname(_vfs, name, size, out) {
          return wasm.cstrncpy(out, name, size) < size ? 0 : capi.SQLITE_CANTOPEN;
        },
      },
    },
  });
  return MEMORY_VFS;
}
