import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

import type {
  ChunkSettings,
  RowStore,
  SegmentMove,
  StoredChunk,
} from "./row-store.ts";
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
  readonly endsSegmentsOf: readonly string[];
  readonly prepared: ReadonlyMap<number, StagedAt>;
  readonly chunks: IteratorObject<{ index: number; bytes: Uint8Array }>;
  readonly deleteFrom: number | undefined;
  readonly size: number | undefined;
}

interface Moves {
  readonly segments: (SegmentMove & { readonly file: string })[];
  readonly places: Map<number, StagedAt>;
}

const key = (file: string, index: number) => `${index}:${file}`;
const slotKey = (file: string, { segment, start }: StagedAt) =>
  `g${segment}.${start}:${file}`;
const STEP_BYTES = 256 * 1024;
const SEGMENT_BYTES = STEP_BYTES / 4;

export class ChunkStore {
  readonly chunkSize: number;
  readonly chunksPerSegment: number;
  readonly #rows: RowStore;
  readonly #params: Record<number, number>;
  readonly #cache = new Map<string, Uint8Array>();
  readonly #spillBytes: number;
  readonly #spillTargetBytes: number;
  readonly #commitBytes: number;
  readonly #segmentsOfAMove: number;
  readonly #dirtyFiles = new Map<StoredFile, number>();
  readonly #segments = new Map<string, number[]>();
  readonly #moves = new Map<string, Moves>();
  #nextSegment = 0;
  #lastSegment:
    | {
        readonly file: string;
        readonly segment: number;
        readonly data: Uint8Array;
      }
    | undefined;
  #cacheLimit: number;
  #readsWholeSegments = false;
  readonly #onFailedCommit: (error: unknown) => void;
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
    {
      cacheBytes,
      spillBytes,
      commitBytes = spillBytes,
      onFailedCommit = () => undefined,
    }: {
      cacheBytes: number;
      spillBytes: number;
      commitBytes?: number;
      onFailedCommit?: (error: unknown) => void;
    },
  ) {
    this.chunkSize = settings.chunkSize;
    this.chunksPerSegment = Math.max(
      1,
      Math.floor(STEP_BYTES / settings.chunkSize),
    );
    this.#rows = rows;
    this.#params = { [constants.ZSTD_c_compressionLevel]: settings.level };
    this.#cacheLimit = cacheBytes;
    this.#spillBytes = spillBytes;
    this.#spillTargetBytes = (spillBytes * 7) / 8;
    this.#commitBytes = commitBytes;
    this.#segmentsOfAMove = Math.max(
      1,
      Math.floor(spillBytes / 4 / SEGMENT_BYTES),
    );
    this.#onFailedCommit = onFailedCommit;
    this.#rowsRead = rows.rows.read;
    this.#rowsWritten = rows.rows.written;
    for (const [file, segments] of Map.groupBy(
      rows.readMoves(),
      (move) => move.file,
    )) {
      this.#startMoves(file, segments);
      this.#nextSegment = Math.max(
        this.#nextSegment,
        segments.at(-1)!.segment + 1,
      );
    }
  }

  read(file: string, index: number): Uint8Array | undefined {
    const at = key(file, index);
    const held = this.#touch(at);
    if (held) return held;
    const moving = this.#moves.get(file)?.places.get(index);
    const data = moving
      ? this.#stagedData(file, moving)
      : this.#rows.readChunks(file, index, index + 1)[0]?.data;
    if (!data) return undefined;
    const bytes = zstdDecompressSync(data);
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

  stage(
    file: string,
    slots: readonly Uint8Array[],
    ended: readonly number[],
  ): StagedAt[] {
    return this.#writeSegment(
      file,
      slots.map((bytes) => this.#encode(bytes)),
      ended,
    );
  }

  commit(
    file: string,
    { endsSegmentsOf, prepared, chunks, deleteFrom, size }: ChunkCommit,
  ): void {
    while (this.#moves.has(file)) this.#moveSegments(file);
    if (deleteFrom !== undefined) this.forget(file, deleteFrom);
    const written = new Set<number>();
    const ready = Array.from(
      Map.groupBy(prepared, ([, { segment }]) => segment),
      ([segment, places]): SegmentMove => ({
        segment,
        places: places.map(([index, { start, length }]) => ({
          index,
          start,
          length,
        })),
      }),
    );
    for (const index of prepared.keys()) this.#drop(key(file, index));
    let encoded: StoredChunk[] = [];
    let encodedBytes = 0;
    this.#readsWholeSegments = true;
    try {
      for (const { index, bytes } of chunks) {
        written.add(index);
        const data = this.#encode(bytes);
        this.#remember(key(file, index), bytes);
        encoded.push({ index, data });
        encodedBytes += data.length;
        if (encodedBytes <= this.#commitBytes) continue;
        ready.push(...this.#stageReady(file, encoded));
        encoded = [];
        encodedBytes = 0;
      }
      const ends = new Set(
        ready.length > 0 ? [file, ...endsSegmentsOf] : endsSegmentsOf,
      );
      const movesLater = prepared.size > 0 && !this.#rows.wipes(file);
      this.#rows.transaction(() => {
        if (deleteFrom !== undefined) this.#rows.deleteChunks(file, deleteFrom);
        for (const move of ready) {
          if (movesLater) {
            this.#rows.writeMove(file, move);
            continue;
          }
          const { segment, places } = move;
          const data = this.#rows.readStaged(file, segment);
          if (!data)
            throw new Error(
              `the staged segment ${segment} of ${file} is missing`,
            );
          for (const { index, start, length } of places)
            this.#rows.writeChunk(file, {
              index,
              data: data.slice(start, start + length),
            });
        }
        for (const chunk of encoded) this.#rows.writeChunk(file, chunk);
        if (size !== undefined) this.#rows.writeFile(file, { size });
        if (!movesLater)
          for (const ended of ends) this.#rows.deleteStaged(ended);
      });
      if (movesLater) this.#startMoves(file, this.#leftBy(ends, ready));
      for (const ended of ends) this.#segments.delete(ended);
    } catch (error) {
      for (const index of written) this.#drop(key(file, index));
      this.#onFailedCommit(error);
      throw error;
    } finally {
      this.#readsWholeSegments = false;
      for (const ended of endsSegmentsOf) this.#forgetSegments(ended);
    }
  }

  moveCommitted(): boolean {
    const [file] = this.#moves.keys();
    if (file === undefined) return false;
    this.#moveSegments(file);
    return true;
  }

  #leftBy(
    ends: ReadonlySet<string>,
    ready: readonly SegmentMove[],
  ): Moves["segments"] {
    const placesOf = new Map(
      ready.map(({ segment, places }) => [segment, places]),
    );
    return [...ends]
      .flatMap((file) =>
        (this.#segments.get(file) ?? []).map((segment) => ({
          file,
          segment,
          places: placesOf.get(segment) ?? [],
        })),
      )
      .toSorted((a, b) => a.segment - b.segment);
  }

  #startMoves(file: string, segments: Moves["segments"]): void {
    this.#moves.set(file, {
      segments,
      places: new Map(
        segments.flatMap(({ segment, places }) =>
          places.map(({ index, start, length }) => [
            index,
            { segment, start, length },
          ]),
        ),
      ),
    });
  }

  /** Takes the last segments first: where the host cuts the free pages off its file, those are at the end of it, and SQLite moves no other page. */
  #moveSegments(file: string): void {
    const { segments, places } = this.#moves.get(file)!;
    const moved = segments.slice(-this.#segmentsOfAMove);
    const chunks = moved.flatMap((move) => {
      if (move.places.length === 0) return [];
      const data = this.#rows.readStaged(move.file, move.segment);
      if (!data)
        throw new Error(
          `the staged segment ${move.segment} of ${file} is missing`,
        );
      return move.places.map(({ index, start, length }) => ({
        index,
        data: data.slice(start, start + length),
      }));
    });
    this.#rows.transaction(() => {
      for (const move of moved)
        this.#rows.deleteSegment(move.file, move.segment);
      for (const chunk of chunks) this.#rows.writeChunk(file, chunk);
    });
    segments.length -= moved.length;
    for (const { index } of chunks) places.delete(index);
    if (segments.length === 0) this.#moves.delete(file);
  }

  deleteFile(file: string): void {
    const left = this.#moves.get(file)?.segments ?? [];
    this.#rows.transaction(() => {
      for (const move of left)
        this.#rows.deleteSegment(move.file, move.segment);
      this.#rows.deleteFile(file);
    });
    this.#moves.delete(file);
    this.forget(file, 0);
  }

  stageNextStep(
    file: string,
    chunks: IteratorObject<{ index: number; bytes: Uint8Array }>,
    ended: readonly number[],
  ): (StagedAt & { readonly index: number })[] {
    const encoded: StoredChunk[] = [];
    let encodedBytes = 0;
    this.#readsWholeSegments = true;
    try {
      for (const { index, bytes } of chunks) {
        const data = this.#encode(bytes);
        encoded.push({ index, data });
        encodedBytes += data.length;
        if (encodedBytes >= STEP_BYTES) break;
      }
    } finally {
      this.#readsWholeSegments = false;
    }
    this.endSegments(file, ended);
    return this.#stageReady(file, encoded).flatMap(({ segment, places }) =>
      places.map((place) => ({ segment, ...place })),
    );
  }

  #stageReady(file: string, chunks: readonly StoredChunk[]): SegmentMove[] {
    const segments: SegmentMove[] = [];
    for (let from = 0; from < chunks.length;) {
      let to = from + 1;
      let bytes = chunks[from]!.data.length;
      while (
        to < chunks.length &&
        bytes + chunks[to]!.data.length <= SEGMENT_BYTES
      )
        bytes += chunks[to++]!.data.length;
      const group = chunks.slice(from, to);
      const places = this.#writeSegment(
        file,
        group.map(({ data }) => data),
      );
      segments.push({
        segment: places[0]!.segment,
        places: group.map(({ index }, slot) => {
          const { start, length } = places[slot]!;
          return { index, start, length };
        }),
      });
      from = to;
    }
    return segments;
  }

  #writeSegment(
    file: string,
    slots: readonly Uint8Array[],
    ended: readonly number[] = [],
  ): StagedAt[] {
    const segment = this.#nextSegment++;
    const data = new Uint8Array(
      slots.reduce((sum, slot) => sum + slot.length, 0),
    );
    const places: StagedAt[] = [];
    let start = 0;
    for (const slot of slots) {
      data.set(slot, start);
      places.push({ segment, start, length: slot.length });
      start += slot.length;
    }
    this.#rows.transaction(() => {
      this.#deleteEnded(file, ended);
      this.#rows.writeStaged(file, { segment, data });
    });
    this.#segments.getOrInsert(file, []).push(segment);
    return places;
  }

  endSegments(file: string, ended: readonly number[]): void {
    this.#rows.transaction(() => this.#deleteEnded(file, ended));
  }

  #deleteEnded(file: string, ended: readonly number[]): void {
    if (ended.length === 0 || this.#rows.wipes(file)) return;
    for (const segment of ended) this.#rows.deleteSegment(file, segment);
    const dropped = new Set(ended);
    this.#segments.set(
      file,
      this.#segments.get(file)!.filter((segment) => !dropped.has(segment)),
    );
  }

  dropSegments(files: readonly string[]): void {
    for (const file of files) this.#forgetSegments(file);
    if (files.length > 0)
      this.#rows.transaction(() => {
        for (const file of files) this.#rows.deleteStaged(file);
      });
    for (const file of files) this.#segments.delete(file);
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

  #stagedData(file: string, at: StagedAt): Uint8Array {
    const last = this.#lastSegment;
    if (last?.file === file && last.segment === at.segment)
      return last.data.subarray(at.start, at.start + at.length);
    const data = this.#rows.readStaged(
      file,
      at.segment,
      this.#readsWholeSegments
        ? undefined
        : { start: at.start, length: at.length },
    );
    if (!data)
      throw new Error(`the staged segment ${at.segment} of ${file} is missing`);
    if (!this.#readsWholeSegments) return data;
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
