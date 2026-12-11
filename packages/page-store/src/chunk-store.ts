import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

import type { ChunkSettings, RowStore } from "./row-store.ts";

export const PAGE = 4096;

export interface PageStoreCounters {
  readonly rowsRead: number;
  readonly rowsWritten: number;
  readonly rawBytesPut: number;
  readonly storedBytesPut: number;
  readonly dirtyPeakBytes: number;
}

export interface ChunkCommit {
  /** Read once, in order: the commit keeps no decoded chunk that the cache drops. */
  readonly chunks: Iterable<{ index: number; bytes: Uint8Array }>;
  readonly deleteFrom: number | undefined;
  readonly size: number | undefined;
}

const key = (file: string, index: number) => `${index}:${file}`;

export class ChunkStore {
  readonly chunkSize: number;
  readonly #rows: RowStore;
  readonly #params: Record<number, number>;
  readonly #cache = new Map<string, Uint8Array>();
  #cacheLimit: number;
  #cacheBytes = 0;
  #rowsRead: number;
  #rowsWritten: number;
  #rawBytesPut = 0;
  #storedBytesPut = 0;
  #dirtyBytes = 0;
  #dirtyPeakBytes = 0;

  constructor(rows: RowStore, settings: ChunkSettings, cacheBytes: number) {
    this.chunkSize = settings.chunkSize;
    this.#rows = rows;
    this.#params = { [constants.ZSTD_c_compressionLevel]: settings.level };
    this.#cacheLimit = cacheBytes;
    this.#rowsRead = rows.rows.read;
    this.#rowsWritten = rows.rows.written;
  }

  read(file: string, index: number): Uint8Array | undefined {
    const at = key(file, index);
    const held = this.#cache.get(at);
    if (held) {
      this.#cache.delete(at);
      this.#cache.set(at, held);
      return held;
    }
    const [row] = this.#rows.readChunks(file, index, index + 1);
    if (!row) return undefined;
    const bytes = zstdDecompressSync(row.data);
    this.#remember(at, bytes);
    return bytes;
  }

  commit(file: string, { chunks, deleteFrom, size }: ChunkCommit): void {
    if (deleteFrom !== undefined) this.forget(file, deleteFrom);
    const encoded: { index: number; data: Uint8Array }[] = [];
    let rawBytes = 0;
    for (const { index, bytes } of chunks) {
      encoded.push({
        index,
        data: zstdCompressSync(bytes, { params: this.#params }),
      });
      rawBytes += bytes.length;
      this.#remember(key(file, index), bytes);
    }
    try {
      this.#rows.transaction(() => {
        if (deleteFrom !== undefined) this.#rows.deleteChunks(file, deleteFrom);
        for (const chunk of encoded) this.#rows.writeChunk(file, chunk);
        if (size !== undefined) this.#rows.writeFile(file, { size });
      });
    } catch (error) {
      this.forget(file, 0);
      throw error;
    }
    this.#rawBytesPut += rawBytes;
    for (const { data } of encoded) this.#storedBytesPut += data.length;
  }

  forget(file: string, from: number): void {
    for (const [at, bytes] of this.#cache) {
      const split = at.indexOf(":");
      if (at.slice(split + 1) === file && Number(at.slice(0, split)) >= from) {
        this.#cache.delete(at);
        this.#cacheBytes -= bytes.length;
      }
    }
  }

  setCacheBytes(bytes: number): void {
    this.#cacheLimit = bytes;
    this.#evict();
  }

  dirty(bytes: number): void {
    this.#dirtyBytes += bytes;
    this.#dirtyPeakBytes = Math.max(this.#dirtyPeakBytes, this.#dirtyBytes);
  }

  takeCounters(): PageStoreCounters {
    const { read, written } = this.#rows.rows;
    const counters = {
      rowsRead: read - this.#rowsRead,
      rowsWritten: written - this.#rowsWritten,
      rawBytesPut: this.#rawBytesPut,
      storedBytesPut: this.#storedBytesPut,
      dirtyPeakBytes: this.#dirtyPeakBytes,
    };
    this.#rowsRead = read;
    this.#rowsWritten = written;
    this.#rawBytesPut = 0;
    this.#storedBytesPut = 0;
    this.#dirtyPeakBytes = this.#dirtyBytes;
    return counters;
  }

  #remember(at: string, bytes: Uint8Array): void {
    const before = this.#cache.get(at);
    if (before) {
      this.#cache.delete(at);
      this.#cacheBytes -= before.length;
    }
    this.#cache.set(at, bytes);
    this.#cacheBytes += bytes.length;
    this.#evict();
  }

  #evict(): void {
    for (const [oldest, held] of this.#cache) {
      if (this.#cacheBytes <= this.#cacheLimit) break;
      this.#cache.delete(oldest);
      this.#cacheBytes -= held.length;
    }
  }
}
