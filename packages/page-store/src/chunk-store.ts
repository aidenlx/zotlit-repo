import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

import type { ChunkSettings, RowStore } from "./row-store.ts";
import type { StoredFile } from "./stored-file.ts";

export const PAGE = 4096;

export interface PageStoreCounters {
  readonly rowsRead: number;
  readonly rowsWritten: number;
  readonly rawBytesPut: number;
  readonly storedBytesPut: number;
  readonly dirtyPeakBytes: number;
  /** The peak of the changed pages and the memory files (journals and temporary files) that the page store holds. */
  readonly heldPeakBytes: number;
}

export interface StagedAt {
  readonly segment: number;
  readonly start: number;
  readonly length: number;
}

export interface ChunkCommit {
  readonly deletesSegments: boolean;
  readonly chunks: IteratorObject<{ index: number; bytes: Uint8Array }>;
  readonly deleteFrom: number | undefined;
  readonly size: number | undefined;
}

const key = (file: string, index: number) => `${index}:${file}`;
const slotKey = (file: string, { segment, start }: StagedAt) =>
  `g${segment}.${start}:${file}`;
const SEGMENT_BYTES = 256 * 1024;

export class ChunkStore {
  readonly chunkSize: number;
  readonly chunksPerSegment: number;
  readonly #rows: RowStore;
  readonly #params: Record<number, number>;
  readonly #cache = new Map<string, Uint8Array>();
  readonly #spillBytes: number;
  readonly #spillTargetBytes: number;
  readonly #dirtyFiles = new Map<StoredFile, number>();
  #nextSegment = 0;
  #lastSegment:
    | {
        readonly file: string;
        readonly segment: number;
        readonly data: Uint8Array;
      }
    | undefined;
  #cacheLimit: number;
  #committing = false;
  #cacheBytes = 0;
  #rowsRead: number;
  #rowsWritten: number;
  #rawBytesPut = 0;
  #storedBytesPut = 0;
  #dirtyBytes = 0;
  #dirtyPeakBytes = 0;
  #heldBytes = 0;
  #heldPeakBytes = 0;

  constructor(
    rows: RowStore,
    settings: ChunkSettings,
    { cacheBytes, spillBytes }: { cacheBytes: number; spillBytes: number },
  ) {
    this.chunkSize = settings.chunkSize;
    this.chunksPerSegment = Math.max(
      1,
      Math.floor(SEGMENT_BYTES / settings.chunkSize),
    );
    this.#rows = rows;
    this.#params = { [constants.ZSTD_c_compressionLevel]: settings.level };
    this.#cacheLimit = cacheBytes;
    this.#spillBytes = spillBytes;
    this.#spillTargetBytes = (spillBytes * 7) / 8;
    this.#rowsRead = rows.rows.read;
    this.#rowsWritten = rows.rows.written;
  }

  read(file: string, index: number): Uint8Array | undefined {
    const at = key(file, index);
    const held = this.#touch(at);
    if (held) return held;
    const [row] = this.#rows.readChunks(file, index, index + 1);
    if (!row) return undefined;
    const bytes = zstdDecompressSync(row.data);
    this.#remember(at, bytes);
    return bytes;
  }

  readStaged(file: string, at: StagedAt): Uint8Array {
    const cached = slotKey(file, at);
    const held = this.#touch(cached);
    if (held) return held;
    const bytes = zstdDecompressSync(this.#stagedData(file, at));
    this.#remember(cached, bytes);
    return bytes;
  }

  /** Writes the slots as one new staged segment of `file`. Each segment number is new in this store, so no cached slot of a dropped segment is read again. */
  stage(file: string, slots: readonly Uint8Array[]): StagedAt[] {
    const segment = this.#nextSegment++;
    const encoded = slots.map((bytes) => this.#encode(bytes));
    const data = new Uint8Array(
      encoded.reduce((sum, slot) => sum + slot.length, 0),
    );
    const places: StagedAt[] = [];
    let start = 0;
    for (const slot of encoded) {
      data.set(slot, start);
      places.push({ segment, start, length: slot.length });
      start += slot.length;
    }
    this.#rows.writeStaged(file, { segment, data });
    return places;
  }

  commit(
    file: string,
    { deletesSegments, chunks, deleteFrom, size }: ChunkCommit,
  ): void {
    if (deleteFrom !== undefined) this.forget(file, deleteFrom);
    const written = new Set<number>();
    this.#committing = true;
    try {
      this.#rows.transaction(() => {
        if (deleteFrom !== undefined) this.#rows.deleteChunks(file, deleteFrom);
        for (const { index, bytes } of chunks) {
          written.add(index);
          this.#rows.writeChunk(file, { index, data: this.#encode(bytes) });
          this.#remember(key(file, index), bytes);
        }
        if (size !== undefined) this.#rows.writeFile(file, { size });
        if (deletesSegments) this.#rows.deleteStaged(file);
      });
    } catch (error) {
      for (const index of written) this.#drop(key(file, index));
      throw error;
    } finally {
      this.#committing = false;
      if (deletesSegments) this.#forgetSegments(file);
    }
  }

  /** Deletes each staged segment of `file` and forgets its cached slots. */
  dropSegments(file: string): void {
    this.#forgetSegments(file);
    this.#rows.deleteStaged(file);
  }

  forget(file: string, from: number): void {
    for (const at of this.#cache.keys()) {
      const split = at.indexOf(":");
      if (at.slice(split + 1) === file && Number(at.slice(0, split)) >= from)
        this.#drop(at);
    }
  }

  setCacheBytes(bytes: number): void {
    this.#cacheLimit = bytes;
    this.#evict();
  }

  dirty(file: StoredFile, bytes: number): void {
    const left = (this.#dirtyFiles.get(file) ?? 0) + bytes;
    if (left === 0) this.#dirtyFiles.delete(file);
    else this.#dirtyFiles.set(file, left);
    this.#dirtyBytes += bytes;
    this.#dirtyPeakBytes = Math.max(this.#dirtyPeakBytes, this.#dirtyBytes);
    this.hold(bytes);
  }

  hold(bytes: number): void {
    this.#heldBytes += bytes;
    this.#heldPeakBytes = Math.max(this.#heldPeakBytes, this.#heldBytes);
  }

  /**
   * Makes room for `bytes` of new changed pages: when they would pass the
   * spill limit, the files with the most changed pages write them to staged
   * segments until the changed pages are below the spill target.
   */
  makeRoom(bytes: number): void {
    if (this.#dirtyBytes + bytes <= this.#spillBytes) return;
    for (
      let excess = this.#dirtyBytes + bytes - this.#spillTargetBytes;
      excess > 0;
      excess = this.#dirtyBytes + bytes - this.#spillTargetBytes
    ) {
      let largest: StoredFile | undefined;
      let most = 0;
      for (const [file, dirty] of this.#dirtyFiles)
        if (dirty > most) [largest, most] = [file, dirty];
      if (!largest) return;
      largest.spill(excess);
    }
  }

  takeCounters(): PageStoreCounters {
    const { read, written } = this.#rows.rows;
    const counters = {
      rowsRead: read - this.#rowsRead,
      rowsWritten: written - this.#rowsWritten,
      rawBytesPut: this.#rawBytesPut,
      storedBytesPut: this.#storedBytesPut,
      dirtyPeakBytes: this.#dirtyPeakBytes,
      heldPeakBytes: this.#heldPeakBytes,
    };
    this.#rowsRead = read;
    this.#rowsWritten = written;
    this.#rawBytesPut = 0;
    this.#storedBytesPut = 0;
    this.#dirtyPeakBytes = this.#dirtyBytes;
    this.#heldPeakBytes = this.#heldBytes;
    return counters;
  }

  /** A commit reads the slots in segment order, so it reads a whole segment once; a read in a transaction reads one slot. */
  #stagedData(file: string, at: StagedAt): Uint8Array {
    const last = this.#lastSegment;
    if (last?.file === file && last.segment === at.segment)
      return last.data.subarray(at.start, at.start + at.length);
    const data = this.#rows.readStaged(
      file,
      at.segment,
      this.#committing ? undefined : { start: at.start, length: at.length },
    );
    if (!data)
      throw new Error(`the staged segment ${at.segment} of ${file} is missing`);
    if (!this.#committing) return data;
    this.#lastSegment = { file, segment: at.segment, data };
    return data.subarray(at.start, at.start + at.length);
  }

  #encode(bytes: Uint8Array): Uint8Array {
    const data = zstdCompressSync(bytes, { params: this.#params });
    this.#rawBytesPut += bytes.length;
    this.#storedBytesPut += data.length;
    return data;
  }

  #forgetSegments(file: string): void {
    this.#lastSegment = undefined;
    for (const at of this.#cache.keys())
      if (at.startsWith("g") && at.slice(at.indexOf(":") + 1) === file)
        this.#drop(at);
  }

  #touch(at: string): Uint8Array | undefined {
    const held = this.#cache.get(at);
    if (held) {
      this.#cache.delete(at);
      this.#cache.set(at, held);
    }
    return held;
  }

  #drop(at: string): void {
    const held = this.#cache.get(at);
    if (!held) return;
    this.#cache.delete(at);
    this.#cacheBytes -= held.length;
  }

  #remember(at: string, bytes: Uint8Array): void {
    this.#drop(at);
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
