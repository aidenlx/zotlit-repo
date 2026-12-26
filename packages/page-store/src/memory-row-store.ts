import type {
  ChunkSettings,
  FileFacts,
  RowStore,
  SegmentMove,
  StoredChunk,
} from "./row-store.ts";

export interface MemoryRowStore extends RowStore {
  stagedRows(): number;
}

export function memoryRowStore(): MemoryRowStore {
  const rows = { read: 0, written: 0 };
  let settings: ChunkSettings | undefined;
  const files = new Map<string, FileFacts>();
  const chunks = new Map<string, Map<number, Uint8Array>>();
  const staged = new Map<string, Map<number, Uint8Array>>();
  let moves: readonly (SegmentMove & { readonly file: string })[] = [];
  let undo: (() => void)[] | undefined;

  const chunksOf = (file: string, of = chunks) => {
    let held = of.get(file);
    if (!held) of.set(file, (held = new Map<number, Uint8Array>()));
    return held;
  };
  const setFile = (file: string, facts: FileFacts | undefined) => {
    const before = files.get(file);
    undo?.push(() => (before ? files.set(file, before) : files.delete(file)));
    if (facts) files.set(file, facts);
    else files.delete(file);
    rows.written++;
  };
  const setIn =
    (of: Map<string, Map<number, Uint8Array>>) =>
    (file: string, index: number, data: Uint8Array | undefined) => {
      const held = chunksOf(file, of);
      const before = held.get(index);
      undo?.push(() => (before ? held.set(index, before) : held.delete(index)));
      if (data) held.set(index, data);
      else held.delete(index);
      rows.written++;
    };
  const setMoves = (next: typeof moves) => {
    const before = moves;
    undo?.push(() => {
      moves = before;
    });
    moves = next;
    rows.written++;
  };
  const moveOf = (file: string, segment: number) =>
    moves.find((move) => move.file === file && move.segment === segment);
  const setChunk = setIn(chunks);
  const setStaged = setIn(staged);

  return {
    rows,
    stagedRows: () =>
      staged.values().reduce((sum, segments) => sum + segments.size, 0),
    readSettings() {
      if (settings) rows.read++;
      return settings;
    },
    writeSettings(next) {
      const before = settings;
      undo?.push(() => {
        settings = before;
      });
      settings = next;
      rows.written++;
    },
    readFile(file) {
      const facts = files.get(file);
      if (facts) rows.read++;
      return facts;
    },
    writeFile: setFile,
    deleteFile(file) {
      for (const index of chunksOf(file).keys())
        setChunk(file, index, undefined);
      if (files.has(file)) setFile(file, undefined);
    },
    readChunks(file, from, to) {
      const found: StoredChunk[] = [];
      for (const [index, data] of chunksOf(file))
        if (index >= from && index < to) found.push({ index, data });
      rows.read += found.length;
      return found.toSorted((a, b) => a.index - b.index);
    },
    writeChunk(file, { index, data }) {
      setChunk(file, index, data);
    },
    deleteChunks(file, from) {
      for (const index of chunksOf(file).keys())
        if (index >= from) setChunk(file, index, undefined);
    },
    readStaged(file, segment, range) {
      const data = staged.get(file)?.get(segment);
      if (!data) return undefined;
      rows.read++;
      return range
        ? data.subarray(range.start, range.start + range.length)
        : data;
    },
    writeStaged(file, { segment, data }) {
      setStaged(file, segment, data);
    },
    deleteStaged(file) {
      for (const [name, held] of staged)
        if (file === undefined || name === file)
          for (const segment of held.keys())
            if (!moveOf(name, segment)) setStaged(name, segment, undefined);
    },
    readMoves: () => [...moves],
    writeMove(file, move) {
      setMoves([...moves, { file, ...move }]);
    },
    deleteSegment(file, segment) {
      const move = moveOf(file, segment);
      if (move) setMoves(moves.filter((other) => other !== move));
      if (staged.get(file)?.has(segment)) setStaged(file, segment, undefined);
    },
    wipes: () => false,
    transaction(body) {
      if (undo) return body();
      const log: (() => void)[] = [];
      undo = log;
      try {
        return body();
      } catch (error) {
        for (const restore of log.toReversed()) restore();
        throw error;
      } finally {
        undo = undefined;
      }
    },
  };
}
