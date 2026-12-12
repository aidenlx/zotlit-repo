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
   * store. No read of a chunk sees it: the commit writes each changed chunk and
   * deletes the segments of its file in one transaction, so a stop before it
   * keeps the chunks of the last commit. `readStaged` gives a segment, or
   * `length` bytes of it from `start`.
   */
  readStaged(
    file: string,
    segment: number,
    range?: { readonly start: number; readonly length: number },
  ): Uint8Array | undefined;
  writeStaged(file: string, staged: StagedSegment): void;
  /** Deletes each staged segment of `file`, or of each file. */
  deleteStaged(file?: string): void;
  /** Runs `body` so that all of its writes happen, or none of them. */
  transaction<T>(body: () => T): T;
}

/**
 * The row store `rows`, with each write that fails calling `stop`. The page
 * store keeps changed pages in memory that no row holds yet, so after a failed
 * write the host ends the engine or the process: `stop` does not return.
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
    transaction: (body) => guard(() => rows.transaction(body))(),
  };
}
