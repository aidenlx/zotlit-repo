import { Schema } from "effect";
import type { App, DataAdapter } from "obsidian";

/**
 * On Obsidian Mobile, a file this large is read by range when the app's local
 * server gives ranges, as on Android: the page then holds only the parts that
 * its caller asks for.
 */
export const RANGE_READ_FROM = 200 * 1024 * 1024;

/**
 * A whole read of a file of this size or larger needs the permission of the
 * user. On iOS a whole read holds about twice the file in the page, and iOS
 * ends a page above its memory limit (1,536 MB on a 3 GB iPhone). On an iPhone
 * SE, ZotLit Reader and Obsidian's own PDF view both opened a 419 MB
 * (399.8 MiB) book, and both lost the page on a 625 MB one.
 */
export const WHOLE_READ_LIMIT = 400 * 1024 * 1024;

export interface FileVersion {
  readonly path: string;
  readonly size: number;
  readonly mtime: number;
}

export function sameVersion(a: FileVersion, b: FileVersion): boolean {
  return a.path === b.path && a.size === b.size && a.mtime === b.mtime;
}

/** Reads of one version of a vault file. A read rejects with `changed` when the file on disk is another version. */
export interface VaultFile extends FileVersion {
  /** Holds only the range in memory. Absent when each read would hold the full file. */
  readonly readRange?: (
    offset: number,
    length: number,
    signal: AbortSignal,
  ) => Promise<Uint8Array>;
  readWhole(
    signal: AbortSignal,
    options?: {
      /** The user permits a read of `WHOLE_READ_LIMIT` or more. */
      readonly large?: boolean;
      /** Gives the bytes in place of a read, for a caller that holds them. */
      readonly from?: () => Promise<Uint8Array>;
    },
  ): Promise<Uint8Array>;
}

export class VaultFileError extends Schema.TaggedError<
  VaultFileError,
  { readonly brand: unique symbol }
>()("VaultFileError", {
  reason: Schema.Literals([
    "missing",
    "unreadable",
    "changed",
    "too-large",
    "failed",
  ]),
  detail: Schema.optionalKey(Schema.String),
  /** The version on disk that is too large. */
  disk: Schema.optionalKey(
    Schema.Struct({
      path: Schema.String,
      size: Schema.Finite,
      mtime: Schema.Finite,
    }),
  ),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail ?? `The vault file could not be read: ${this.reason}`;
  }
}

export const isVaultFileError = Schema.is(VaultFileError);

/** Obsidian's desktop FileSystemAdapter keeps Node's `fs/promises` as `fsPromises`; the Mobile adapter has neither member. */
interface NodeVaultAdapter extends DataAdapter {
  readonly fsPromises: {
    open(path: string, flags: "r"): Promise<NodeFileHandle>;
  };
  getFullPath(normalizedPath: string): string;
  /** Stats the file again, and reports a change as the vault's `modify`. */
  reconcileInternalFile?(normalizedPath: string): Promise<void>;
}

interface NodeFileHandle {
  stat(): Promise<{ readonly size: number; readonly mtimeMs: number }>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>;
  close(): Promise<void>;
}

const hasNode = (adapter: DataAdapter): adapter is NodeVaultAdapter =>
  "fsPromises" in adapter &&
  typeof adapter.fsPromises === "object" &&
  adapter.fsPromises !== null &&
  "getFullPath" in adapter &&
  typeof adapter.getFullPath === "function";

const changed = () => VaultFileError.make({ reason: "changed" });

async function onDisk(
  adapter: DataAdapter,
  path: string,
  signal: AbortSignal,
): Promise<FileVersion> {
  signal.throwIfAborted();
  const stat = await adapter.stat(path).catch((cause: unknown) => {
    throw VaultFileError.make({ reason: "unreadable", cause });
  });
  signal.throwIfAborted();
  if (
    stat?.type !== "file" ||
    !Number.isSafeInteger(stat.size) ||
    stat.size < 0 ||
    !Number.isFinite(stat.mtime)
  )
    throw VaultFileError.make({ reason: "unreadable" });
  return { path, size: stat.size, mtime: stat.mtime };
}

type PinnedRead = NonNullable<VaultFile["readRange"]>;

function desktopRead(
  adapter: NodeVaultAdapter,
  opened: FileVersion,
): PinnedRead {
  const { path } = opened;
  return async (offset, length, signal) => {
    signal.throwIfAborted();
    const handle = await adapter.fsPromises.open(
      adapter.getFullPath(path),
      "r",
    );
    try {
      const checkDescriptor = async () => {
        const { size, mtimeMs } = await handle.stat();
        const same = sameVersion(opened, {
          path,
          size,
          mtime: Math.round(mtimeMs),
        });
        if (!same) void adapter.reconcileInternalFile?.(path);
        signal.throwIfAborted();
        if (!same) throw changed();
      };
      await checkDescriptor();
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length;) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(
          bytes,
          at,
          length - at,
          offset + at,
        );
        if (bytesRead <= 0 || bytesRead > length - at) throw changed();
        at += bytesRead;
      }
      await checkDescriptor();
      return bytes;
    } finally {
      await handle.close();
    }
  };
}

const PROBE_BYTES = 2048;

const STALL_MS = 30_000;

// Capacitor on Android can answer one of two range requests at once with the
// Content-Range of the other: https://github.com/ionic-team/capacitor/pull/8357
const ANDROID_SERVER = /^https?:\/\/localhost\//;
const LOCK_OF_ALL_PLUGINS = "zotlit-local-server";

interface RangeRequest {
  readonly offset: number;
  readonly length: number;
  readonly cache?: RequestCache;
}

interface RangeAnswer {
  readonly status: number;
  readonly total: number | null;
  readonly readUpTo: (limit: number) => Promise<Uint8Array>;
}

type ReadInTurn = <T>(
  request: RangeRequest,
  take: (answer: RangeAnswer) => Promise<T>,
) => Promise<T>;

async function unlessStalled<T>(
  step: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stalled = new AbortController();
  const { promise: limit, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = VaultFileError.make({
      reason: "failed",
      detail: `The local server sent no byte for ${STALL_MS / 1000} s`,
    });
    reject(error);
    stalled.abort(error);
  }, STALL_MS);
  try {
    return await Promise.race([step(stalled.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function totalOf(
  response: Response,
  { offset, length }: RangeRequest,
): number | null {
  const [range, size] =
    response.headers.get("Content-Range")?.trim().split("/") ?? [];
  const total = Number(size);
  return response.status === 206 &&
    range === `bytes ${offset}-${offset + length - 1}` &&
    Number.isSafeInteger(total)
    ? total
    : null;
}

function localServerTurn<T>(
  url: string,
  run: (read: ReadInTurn) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const read: ReadInTurn = async (request, take) => {
    const { offset, length, cache } = request;
    const response = await unlessStalled((stalled) =>
      fetch(url, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
        cache,
        signal: signal ? AbortSignal.any([signal, stalled]) : stalled,
      }),
    );
    const reader = response.body?.getReader();
    const readUpTo = async (limit: number): Promise<Uint8Array> => {
      const bytes = new Uint8Array(limit);
      let filled = 0;
      while (reader && filled < limit) {
        const { value, done } = await unlessStalled(() => reader.read());
        if (done) break;
        const taken = value.subarray(0, limit - filled);
        bytes.set(taken, filled);
        filled += taken.length;
      }
      return bytes.subarray(0, filled);
    };
    try {
      return await take({
        status: response.status,
        total: totalOf(response, request),
        readUpTo,
      });
    } finally {
      // The Android server sends the file on to its end, past the range asked for.
      await reader?.cancel().catch(() => undefined);
    }
  };
  return ANDROID_SERVER.test(url)
    ? navigator.locks.request(LOCK_OF_ALL_PLUGINS, { signal }, () => run(read))
    : run(read);
}

interface RangeRead {
  readonly status: number;
  readonly total: number | null;
  readonly bytes: Uint8Array | null;
}

function readIn(
  read: ReadInTurn,
  {
    offset,
    length,
    size,
  }: {
    readonly offset: number;
    readonly length: number;
    readonly size?: number;
  },
): Promise<RangeRead> {
  return read(
    { offset, length, cache: "no-store" },
    async ({ status, total, readUpTo }) => {
      if (total === null || (size !== undefined && total !== size)) {
        return { status, total, bytes: null };
      }
      const bytes = await readUpTo(length);
      return { status, total, bytes: bytes.length === length ? bytes : null };
    },
  );
}

/**
 * Whether the server of `url` gives one range of the file. It reads two
 * overlapping ranges, which must agree, so a server that answers 206 but sends
 * the file from its first byte gives none. A server that ignores `Range`
 * answers 200, as Obsidian on iOS does for a PDF; the check cancels that body,
 * so it reads no more of the file. The file must hold at least 2 KiB.
 */
export function servesRanges(url: string): Promise<boolean> {
  return localServerTurn(url, async (read) => {
    const head = await readIn(read, { offset: 0, length: PROBE_BYTES });
    if (!head.bytes || head.total === null) return false;
    const { bytes, total } = head;
    const half = PROBE_BYTES / 2;
    const tail = await readIn(read, {
      offset: half,
      length: half,
      size: total,
    });
    return (
      tail.bytes?.every((byte, index) => byte === bytes[half + index]) ?? false
    );
  });
}

/** Reads ranges of a file by URL, with no check that the file stays the same. */
export function fetchRange(
  url: string,
): (offset: number, length: number) => Promise<Uint8Array> {
  return (offset, length) =>
    localServerTurn(url, (read) =>
      read({ offset, length }, async ({ status, total, readUpTo }) => {
        const failed = (detail: string) =>
          VaultFileError.make({ reason: "failed", detail });
        if (status === 404)
          throw VaultFileError.make({
            reason: "missing",
            detail: `No file at ${url}`,
          });
        if (status === 206) {
          if (total === null)
            throw failed("The file answered with another range");
          return readUpTo(length);
        }
        if (status !== 200) throw failed(`The file answered ${status}`);
        const bytes = await readUpTo(offset + length);
        return bytes.length <= length ? bytes : bytes.subarray(offset);
      }),
    );
}

function localServerRead(
  { vault: { adapter } }: App,
  { path, size }: FileVersion,
): PinnedRead {
  return async (offset, length, signal) => {
    const { bytes, status } = await localServerTurn(
      adapter.getResourcePath(path),
      (read) => readIn(read, { offset, length, size }),
      signal,
    );
    if (!bytes)
      throw VaultFileError.make({
        reason: "failed",
        detail: `The local server answered ${status} with no range of ${path}`,
      });
    return bytes;
  };
}

/** Pins the reads of a file to `opened`, a version that the caller knows. */
export function vaultFileAt(
  app: App,
  opened: FileVersion,
  ranged: boolean,
): VaultFile {
  const { adapter } = app.vault;
  const { path, size } = opened;
  const check = (disk: FileVersion) => {
    if (!sameVersion(opened, disk)) throw changed();
  };
  const between =
    (read: PinnedRead): PinnedRead =>
    async (offset, length, signal) => {
      check(await onDisk(adapter, path, signal));
      const bytes = await read(offset, length, signal);
      check(await onDisk(adapter, path, signal));
      return bytes;
    };
  const read = hasNode(adapter)
    ? desktopRead(adapter, opened)
    : between(localServerRead(app, opened));
  const readRange: PinnedRead = async (offset, length, signal) => {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length <= 0 ||
      offset + length > size
    )
      throw changed();
    return read(offset, length, signal);
  };
  return {
    ...opened,
    ...(ranged && { readRange }),
    readWhole: async (signal, { large = false, from } = {}) => {
      const disk = await onDisk(adapter, path, signal);
      if (disk.size >= WHOLE_READ_LIMIT && !large)
        throw VaultFileError.make({ reason: "too-large", disk });
      check(disk);
      const bytes = await (from?.() ??
        (ranged
          ? read(0, size, signal)
          : adapter.readBinary(path).then((buffer) => new Uint8Array(buffer))));
      check(await onDisk(adapter, path, signal));
      if (bytes.byteLength !== size)
        throw VaultFileError.make({ reason: "unreadable" });
      return bytes;
    },
  };
}

/**
 * Opens the version of a vault file that is on disk.
 *
 * On desktop, each read takes one range of the file through Obsidian's Node
 * `fs`. Obsidian Mobile has no Node. There a file below `RANGE_READ_FROM` is
 * read whole. A larger one is read by range from the app's local server when
 * `servesRanges` finds that the server gives ranges, and whole otherwise.
 * After a change on disk, Obsidian's `TFile.stat` can still report the
 * previous file size.
 */
export async function openVaultFile(
  app: App,
  path: string,
  {
    signal,
    servesRanges: probe,
  }: {
    readonly signal: AbortSignal;
    readonly servesRanges: () => Promise<boolean>;
  },
): Promise<VaultFile> {
  const { adapter } = app.vault;
  let disk = await onDisk(adapter, path, signal);
  let ranged = hasNode(adapter);
  if (!ranged && disk.size >= RANGE_READ_FROM) {
    ranged = await probe();
    disk = await onDisk(adapter, path, signal);
    ranged = ranged && disk.size >= RANGE_READ_FROM;
  }
  return vaultFileAt(app, disk, ranged);
}
