import { Effect, Schema } from "effect";
import type { App, DataAdapter } from "obsidian";

import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { isErrno } from "@zotlit/plugin-kernel/errno.ts";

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
      readonly allowLarge?: boolean;
      readonly held?: () => Promise<Uint8Array>;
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
    "in-icloud",
  ]),
  detail: Schema.optionalKey(Schema.String),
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

const failed = (detail: string) =>
  VaultFileError.make({ reason: "failed", detail });

/** Obsidian itself knows an iCloud vault on iOS by this `dir`. */
const inICloud = (adapter: DataAdapter): boolean =>
  "fs" in adapter &&
  typeof adapter.fs === "object" &&
  adapter.fs !== null &&
  "dir" in adapter.fs &&
  adapter.fs.dir === "ICLOUD";

/** No API of Obsidian tells whether iCloud has downloaded a file. */
const readFailure = (adapter: DataAdapter, cause: unknown): unknown =>
  inICloud(adapter)
    ? VaultFileError.make({
        reason: "in-icloud",
        detail: `The vault is in iCloud: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      })
    : cause;

async function onDisk(
  adapter: DataAdapter,
  path: string,
  signal?: AbortSignal,
): Promise<FileVersion> {
  signal?.throwIfAborted();
  const stat = await adapter.stat(path).catch((cause: unknown) => {
    throw readFailure(
      adapter,
      VaultFileError.make({ reason: "unreadable", cause }),
    );
  });
  signal?.throwIfAborted();
  if (stat === null)
    throw readFailure(adapter, VaultFileError.make({ reason: "missing" }));
  if (
    stat.type !== "file" ||
    !Number.isSafeInteger(stat.size) ||
    stat.size < 0 ||
    !Number.isFinite(stat.mtime)
  )
    throw VaultFileError.make({ reason: "unreadable" });
  return { path, size: stat.size, mtime: stat.mtime };
}

function refuseLarge(disk: FileVersion): void {
  if (disk.size >= WHOLE_READ_LIMIT)
    throw VaultFileError.make({ reason: "too-large", disk });
}

type PinnedRead = NonNullable<VaultFile["readRange"]>;

interface Range {
  readonly offset: number;
  readonly length: number;
}

async function readHandle(
  handle: NodeFileHandle,
  { offset, length }: Range,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(length);
  let filled = 0;
  while (filled < length) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(
      bytes,
      filled,
      length - filled,
      offset + filled,
    );
    if (bytesRead <= 0) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}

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
      const bytes = await readHandle(handle, { offset, length }, signal);
      if (bytes.length < length) throw changed();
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
const LOCK_OF_ALL_PLUGINS = "zotlit-local-server";

interface ServedFile {
  readonly adapter: DataAdapter;
  readonly path: string;
}

interface RangeRequest extends Range {
  readonly expectedTotal?: number;
}

interface RangeAnswer {
  readonly status: number;
  readonly total: number | null;
  readonly bytes: Uint8Array<ArrayBuffer> | null;
}

type ReadInTurn = (request: RangeRequest) => Promise<RangeAnswer>;

async function unlessStalled<T>(
  step: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const stalled = new AbortController();
  const { promise: limit, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = failed(
      `The local server sent no byte for ${STALL_MS / 1000} s`,
    );
    reject(error);
    stalled.abort(error);
  }, STALL_MS);
  try {
    return await Promise.race([step(stalled.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function checkStatus({ status }: Response, path: string): void {
  if (status === 404)
    throw VaultFileError.make({
      reason: "missing",
      detail: `The local server has no file ${path}`,
    });
  if (status !== 200 && status !== 206)
    throw failed(`The local server answered ${status} for ${path}`);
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

async function readUpTo(
  reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let filled = 0;
  while (filled < limit) {
    const { value, done } = await unlessStalled(() => reader.read());
    if (done) break;
    // iOS gives the full file as one chunk.
    if (filled === 0 && value.length === limit) return value;
    bytes ??= new Uint8Array(limit);
    const taken = value.subarray(0, limit - filled);
    bytes.set(taken, filled);
    filled += taken.length;
  }
  return bytes?.subarray(0, filled) ?? new Uint8Array();
}

async function askLocalServer<T>(
  { adapter, path }: ServedFile,
  take: (
    response: Response,
    readUpTo: (limit: number) => Promise<Uint8Array<ArrayBuffer>>,
  ) => Promise<T>,
  { range, signal }: { readonly range?: Range; readonly signal?: AbortSignal },
): Promise<T> {
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  try {
    const response = await unlessStalled((stalled) =>
      fetch(adapter.getResourcePath(path), {
        ...(range && {
          headers: {
            Range: `bytes=${range.offset}-${range.offset + range.length - 1}`,
          },
        }),
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, stalled]) : stalled,
      }),
    );
    reader = response.body?.getReader();
    checkStatus(response, path);
    return await take(response, async (limit) =>
      reader ? readUpTo(reader, limit) : new Uint8Array(),
    );
  } catch (error) {
    signal?.throwIfAborted();
    throw readFailure(adapter, error);
  } finally {
    // The Android server sends the file on to its end, past the range asked for.
    await reader?.cancel().catch(() => undefined);
  }
}

/** A turn starts only when the page thread is free, so reads that follow each other share one. `run` awaits each read before the next. */
function localServerTurn<T>(
  file: ServedFile,
  run: (read: ReadInTurn) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const read: ReadInTurn = (request) =>
    askLocalServer(
      file,
      async (response, readUpTo) => {
        const { length, expectedTotal } = request;
        const { status } = response;
        const total = totalOf(response, request);
        if (
          total === null ||
          (expectedTotal !== undefined && total !== expectedTotal)
        )
          return { status, total, bytes: null };
        const bytes = await readUpTo(length);
        return { status, total, bytes: bytes.length === length ? bytes : null };
      },
      { range: request, signal },
    );
  return navigator.locks.request(LOCK_OF_ALL_PLUGINS, { signal }, () =>
    run(read),
  );
}

async function localServerRead(
  file: ServedFile,
  request: RangeRequest,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const { bytes, status } = await localServerTurn(
    file,
    (read) => read(request),
    signal,
  );
  if (!bytes)
    throw failed(
      `The local server answered ${status} with no range of ${file.path}`,
    );
  return bytes;
}

/** Reads the file with one request. Obsidian's `readBinary` sends a file below 5 MB over the native bridge, which is about 10 times as slow on iOS. */
function localServerWhole(
  file: ServedFile,
  size: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  return askLocalServer(file, (_response, readUpTo) => readUpTo(size), {
    signal,
  });
}

const rangeServers = new WeakMap<DataAdapter, Promise<boolean>>();

/**
 * Whether the app's local server gives one range of a file, asked once for all
 * reads. Two overlapping ranges of `probe` must agree, so a server that answers
 * 206 but sends the file from its first byte gives none. A server that ignores
 * `Range` answers 200, as Obsidian on iOS does.
 */
function servesRanges(adapter: DataAdapter, probe: string): Promise<boolean> {
  const known = rangeServers.get(adapter);
  if (known) return known;
  const asked = localServerTurn({ adapter, path: probe }, async (read) => {
    const { bytes, total } = await read({ offset: 0, length: PROBE_BYTES });
    if (!bytes || total === null) return false;
    const half = PROBE_BYTES / 2;
    const tail = await read({
      offset: half,
      length: half,
      expectedTotal: total,
    });
    return (
      tail.bytes?.every((byte, index) => byte === bytes[half + index]) ?? false
    );
  }).catch((error: unknown) => {
    rangeServers.delete(adapter);
    Effect.runSyncWith(logServices)(
      Effect.logWarning(
        "The range check of the local server failed; reading whole files until the next check",
      ).pipe(
        Effect.annotateLogs({ error, probe }),
        withLogCategory("vault-file"),
      ),
    );
    return false;
  });
  rangeServers.set(adapter, asked);
  return asked;
}

function pinned(
  adapter: DataAdapter,
  opened: FileVersion,
  ranged: boolean,
): VaultFile {
  const { path, size } = opened;
  const check = (disk: FileVersion) => {
    if (!sameVersion(opened, disk)) throw changed();
  };
  const read: PinnedRead = hasNode(adapter)
    ? desktopRead(adapter, opened)
    : async (offset, length, signal) => {
        check(await onDisk(adapter, path, signal));
        const request = { offset, length, expectedTotal: size };
        const bytes = await localServerRead({ adapter, path }, request, signal);
        check(await onDisk(adapter, path, signal));
        return bytes;
      };
  return {
    ...opened,
    ...(ranged && {
      readRange: async (offset, length, signal) => {
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(length) ||
          offset < 0 ||
          length <= 0 ||
          offset + length > size
        )
          throw changed();
        return read(offset, length, signal);
      },
    }),
    readWhole: async (signal, { allowLarge = false, held } = {}) => {
      const disk = await onDisk(adapter, path, signal);
      if (!allowLarge) refuseLarge(disk);
      check(disk);
      const bytes = await (held?.() ??
        (ranged
          ? read(0, size, signal)
          : localServerWhole({ adapter, path }, size, signal)));
      check(await onDisk(adapter, path, signal));
      if (bytes.byteLength !== size)
        throw VaultFileError.make({ reason: "unreadable" });
      return bytes;
    },
  };
}

/**
 * Opens the version of a vault file that is on disk. After a change on disk,
 * Obsidian's `TFile.stat` can still report the previous file size.
 */
export async function openVaultFile(
  { vault: { adapter } }: App,
  path: string,
  {
    signal,
    probe,
  }: {
    readonly signal: AbortSignal;
    /**
     * A vault file of 2 KiB to a few MB, such as the plugin's `main.js`, that
     * tells whether the local server gives ranges: a server that gives none
     * loads the full file for each request.
     */
    readonly probe: string;
  },
): Promise<VaultFile> {
  const ranged = hasNode(adapter) || (await servesRanges(adapter, probe));
  return pinned(adapter, await onDisk(adapter, path, signal), ranged);
}

/**
 * Reads ranges of a file of a few MB that its reader checks by a hash, such as
 * a pack, so no read looks for a change on disk.
 */
export function vaultFileRanges(
  { vault: { adapter } }: App,
  path: string,
): (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>> {
  if (hasNode(adapter))
    return async (offset, length) => {
      const handle = await adapter.fsPromises
        .open(adapter.getFullPath(path), "r")
        .catch((cause: unknown) => {
          throw isErrno(cause, "ENOENT")
            ? VaultFileError.make({ reason: "missing", cause })
            : cause;
        });
      try {
        return await readHandle(handle, { offset, length });
      } finally {
        await handle.close();
      }
    };
  let whole: Promise<Uint8Array<ArrayBuffer>> | undefined;
  return async (offset, length) => {
    if (await servesRanges(adapter, path))
      return localServerRead({ adapter, path }, { offset, length });
    whole ??= onDisk(adapter, path).then((disk) => {
      refuseLarge(disk);
      return localServerWhole({ adapter, path }, disk.size);
    });
    whole.catch(() => {
      whole = undefined;
    });
    return (await whole).slice(offset, offset + length);
  };
}
