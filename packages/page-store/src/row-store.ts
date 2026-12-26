export interface ChunkSettings {
  readonly chunkSize: number;
  readonly codec: string;
  readonly level: number;
}

export interface FileFacts {
  readonly size: number;
}

export interface StoredChunk {
  readonly index: number;
  readonly data: Uint8Array;
}

export interface StagedSegment {
  readonly segment: number;
  readonly data: Uint8Array;
}

export interface ChunkPlace {
  readonly index: number;
  readonly start: number;
  readonly length: number;
}

export interface SegmentMove {
  readonly segment: number;
  readonly places: readonly ChunkPlace[];
}

export interface RowCounts {
  read: number;
  written: number;
}

/**
 * The storage of the page store. A row of a file holds one encoded chunk,
 * keyed by the file and the chunk index. The methods are synchronous because
 * a SQLite VFS is synchronous. `rows` counts the rows that the store reads and
 * writes, as the host bills them.
 */
export interface RowStore {
  readonly rows: RowCounts;
  readSettings(): ChunkSettings | undefined;
  writeSettings(settings: ChunkSettings): void;
  readFile(file: string): FileFacts | undefined;
  writeFile(file: string, facts: FileFacts): void;
  deleteFile(file: string): void;
  /** The chunks with an index from `from` to `to` (excluded) that have a row, in index order. */
  readChunks(file: string, from: number, to: number): StoredChunk[];
  writeChunk(file: string, chunk: StoredChunk): void;
  /** Deletes each chunk with an index of `from` or more. */
  deleteChunks(file: string, from: number): void;
  /**
   * A staged segment holds changed pages of an open transaction of the page
   * store, or chunks that a move names. Without a move, no read of a chunk sees
   * it, so a stop before the commit keeps the chunks of the last commit.
   * `readStaged` gives a segment, or `length` bytes of it from `start`.
   */
  readStaged(
    file: string,
    segment: number,
    range?: { readonly start: number; readonly length: number },
  ): Uint8Array | undefined;
  writeStaged(file: string, staged: StagedSegment): void;
  /** Deletes each staged segment of `file`, or of each file, that no move names. */
  deleteStaged(file?: string): void;
  /**
   * A move is the mark of a commit that left its chunks in a staged segment:
   * the chunks at `places` are newer than the chunk rows of `file`. It stays
   * until `deleteSegment`, also over a stop.
   */
  readMoves(): (SegmentMove & { readonly file: string })[];
  writeMove(file: string, move: SegmentMove): void;
  /** Deletes a staged segment of `file`, and its move when it has one. */
  deleteSegment(file: string, segment: number): void;
  /** Whether a delete leaves no byte of `file` in the storage. The staged segments of such a file must go together, because the delete of one can copy the bytes of the next one. */
  wipes(file: string): boolean;
  /** Runs `body` so that all of its writes happen, or none of them. */
  transaction<T>(body: () => T): T;
}

/**
 * Gives `rows` with a guard on each write and on `transaction`: when one of
 * them throws, the guard calls `stop` with the error. A read that throws does
 * not call `stop`.
 */
export function stopOnFailedWrite(
  rows: RowStore,
  stop: (error: unknown) => never,
): RowStore {
  const guard =
    <A extends unknown[], R>(write: (...args: A) => R) =>
    (...args: A): R => {
      try {
        return write(...args);
      } catch (error) {
        return stop(error);
      }
    };
  return {
    rows: rows.rows,
    readSettings: () => rows.readSettings(),
    writeSettings: guard((settings) => rows.writeSettings(settings)),
    readFile: (file) => rows.readFile(file),
    writeFile: guard((file, facts) => rows.writeFile(file, facts)),
    deleteFile: guard((file) => rows.deleteFile(file)),
    readChunks: (file, from, to) => rows.readChunks(file, from, to),
    writeChunk: guard((file, chunk) => rows.writeChunk(file, chunk)),
    deleteChunks: guard((file, from) => rows.deleteChunks(file, from)),
    readStaged: (file, segment, range) => rows.readStaged(file, segment, range),
    writeStaged: guard((file, staged) => rows.writeStaged(file, staged)),
    deleteStaged: guard((file) => rows.deleteStaged(file)),
    readMoves: () => rows.readMoves(),
    writeMove: guard((file, move) => rows.writeMove(file, move)),
    deleteSegment: guard((file, segment) => rows.deleteSegment(file, segment)),
    wipes: (file) => rows.wipes(file),
    transaction: (body) => guard(() => rows.transaction(body))(),
  };
}
