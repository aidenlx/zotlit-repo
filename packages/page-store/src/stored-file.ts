import type { ChunkStore, StagedAt } from "./chunk-store.ts";
import { PAGE } from "./chunk-store.ts";

interface StagedPages extends StagedAt {
  readonly pageBits: number;
}

const bit = (page: number, perChunk: number) => 1 << (page % perChunk);

export class StoredFile {
  readonly name: string;
  readonly #chunks: ChunkStore;
  readonly #dirty = new Map<number, Uint8Array>();
  /** The staged pages of each chunk, in the order of their segments. */
  readonly #staged = new Map<number, StagedPages>();
  #segments = 0;
  #size: number;
  #storedSize: number;
  #kept: number;
  #transactions = 0;
  readonly #journals = new Set<StoredFile>();

  constructor(name: string, size: number, chunks: ChunkStore) {
    this.name = name;
    this.#chunks = chunks;
    this.#size = this.#storedSize = this.#kept = size;
  }

  get size(): number {
    return this.#size;
  }

  /** The count of transactions that ended, by a commit or a rollback. */
  get transactions(): number {
    return this.#transactions;
  }

  /** Holds `bytes`, the bytes of a journal, until the open transaction ends: then they go. */
  journal(bytes: StoredFile): void {
    this.#journals.add(bytes);
  }

  read(dest: Uint8Array, offset: number): number {
    dest.fill(0);
    const end = Math.min(offset + dest.length, this.#size);
    for (let at = offset; at < end;) {
      const page = Math.floor(at / PAGE);
      const next = Math.min((page + 1) * PAGE, end);
      const from = at - page * PAGE;
      const bytes = this.#dirty.get(page) ?? this.#stagedPage(page);
      if (bytes)
        dest.set(bytes.subarray(from, next - page * PAGE), at - offset);
      else
        this.#readStored(
          dest.subarray(at - offset),
          at,
          Math.min(next, this.#kept),
        );
      at = next;
    }
    return Math.max(0, end - offset);
  }

  readCommitted(dest: Uint8Array, offset: number): void {
    dest.fill(0);
    const end = Math.min(offset + dest.length, this.#storedSize);
    const { chunkSize } = this.#chunks;
    for (let at = offset; at < end;) {
      const next = Math.min((Math.floor(at / chunkSize) + 1) * chunkSize, end);
      this.#readStored(dest.subarray(at - offset), at, next);
      at = next;
    }
  }

  /** Makes room in the spill limit and reads each page that the write changes in part before it changes a byte, so a write that fails changes nothing. */
  write(src: Uint8Array, offset: number): void {
    const end = offset + src.length;
    let added = 0;
    for (let page = Math.floor(offset / PAGE); page * PAGE < end; page++)
      if (!this.#dirty.has(page)) added += PAGE;
    this.#chunks.makeRoom(added);
    const changes: { page: number; bytes: Uint8Array; at: number }[] = [];
    for (let at = offset; at < end;) {
      const page = Math.floor(at / PAGE);
      const start = page * PAGE;
      const next = Math.min(start + PAGE, end);
      let bytes = this.#dirty.get(page);
      if (!bytes) {
        bytes = new Uint8Array(PAGE);
        if (at > start || next < start + PAGE) this.read(bytes, start);
      }
      changes.push({ page, bytes, at });
      at = next;
    }
    for (const { page, bytes, at } of changes) {
      if (!this.#dirty.delete(page)) this.#chunks.dirty(this, PAGE);
      this.#dirty.set(page, bytes);
      const start = page * PAGE;
      bytes.set(
        src.subarray(at - offset, Math.min(start + PAGE, end) - offset),
        at - start,
      );
    }
    this.#size = Math.max(this.#size, end);
  }

  truncate(size: number): void {
    const perChunk = this.#chunks.chunkSize / PAGE;
    const edge = Math.floor(size / PAGE);
    if (size % PAGE !== 0 && !this.#dirty.has(edge)) {
      const staged = this.#stagedPage(edge);
      if (staged) {
        this.#dirty.set(edge, staged.slice());
        this.#chunks.dirty(this, PAGE);
      }
    }
    for (const [index, staged] of this.#staged) {
      let { pageBits } = staged;
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++)
        if (page * PAGE >= size || page === edge)
          pageBits &= ~bit(page, perChunk);
      if (pageBits === 0) this.#staged.delete(index);
      else if (pageBits !== staged.pageBits)
        this.#staged.set(index, { ...staged, pageBits });
    }
    for (const page of this.#dirty.keys()) {
      if (page * PAGE < size) continue;
      this.#dirty.delete(page);
      this.#chunks.dirty(this, -PAGE);
    }
    this.#dirty.get(edge)?.fill(0, size % PAGE);
    this.#size = size;
    this.#kept = Math.min(this.#kept, size);
    if (this.#staged.size === 0) this.#dropSegments();
  }

  commit(): void {
    const { chunkSize } = this.#chunks;
    const shrunk = this.#kept < this.#storedSize;
    if (
      this.#dirty.size === 0 &&
      this.#staged.size === 0 &&
      !shrunk &&
      this.#size === this.#storedSize
    ) {
      this.#dropSegments();
      return;
    }
    const changed = new Set(
      Array.from(this.#dirty.keys(), (page) =>
        Math.floor((page * PAGE) / chunkSize),
      ),
    );
    if (shrunk && this.#kept % chunkSize !== 0)
      changed.add(Math.floor(this.#kept / chunkSize));
    for (const index of this.#staged.keys()) changed.delete(index);
    try {
      this.#chunks.commit(this.name, {
        deletesSegments: this.#segments > 0,
        chunks: Iterator.from([this.#staged.keys(), changed.values()])
          .flatMap((indexes) => indexes)
          .map((index) => ({ index, bytes: this.#chunkBytes(index) })),
        deleteFrom: shrunk ? Math.ceil(this.#kept / chunkSize) : undefined,
        size: this.#size === this.#storedSize ? undefined : this.#size,
      });
    } catch (error) {
      this.rollBack();
      throw error;
    }
    this.#chunks.dirty(this, -this.#dirty.size * PAGE);
    this.#dirty.clear();
    this.#staged.clear();
    this.#segments = 0;
    this.#storedSize = this.#kept = this.#size;
    this.#endTransaction();
  }

  /** Ends the open transaction with no commit: the file reads its last commit again, and its staged segments go. */
  rollBack(): void {
    this.#chunks.dirty(this, -this.#dirty.size * PAGE);
    this.#dirty.clear();
    this.#staged.clear();
    this.#size = this.#kept = this.#storedSize;
    this.#dropSegments();
    this.#endTransaction();
  }

  /** Writes one staged segment of at least `bytes` of the oldest changed pages, or of each changed page when they are fewer. */
  spill(bytes: number): void {
    const { chunksPerSegment } = this.#chunks;
    const perChunk = this.#chunks.chunkSize / PAGE;
    const group = new Map<number, { pageBits: number; bytes: Uint8Array }>();
    let freed = 0;
    for (const first of this.#dirty.keys()) {
      if (freed >= bytes || group.size === chunksPerSegment) break;
      const index = Math.floor(first / perChunk);
      if (group.has(index)) continue;
      const pages: Uint8Array[] = [];
      let pageBits = 0;
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++) {
        const dirty = this.#dirty.get(page);
        if (dirty) freed += PAGE;
        const bytes = dirty ?? this.#stagedPage(page)?.slice();
        if (!bytes) continue;
        pages.push(bytes);
        pageBits |= bit(page, perChunk);
      }
      const joined = new Uint8Array(pages.length * PAGE);
      for (const [at, bytes] of pages.entries()) joined.set(bytes, at * PAGE);
      group.set(index, { pageBits, bytes: joined });
    }
    const places = this.#chunks.stage(
      this.name,
      Array.from(group.values(), ({ bytes }) => bytes),
    );
    this.#segments++;
    for (const [slot, [index, { pageBits }]] of [...group].entries()) {
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++)
        if (this.#dirty.delete(page)) this.#chunks.dirty(this, -PAGE);
      const { segment, start, length } = places[slot]!;
      this.#staged.delete(index);
      this.#staged.set(index, { segment, start, length, pageBits });
    }
  }

  #endTransaction(): void {
    for (const bytes of this.#journals) bytes.truncate(0);
    this.#journals.clear();
    this.#transactions++;
  }

  #dropSegments(): void {
    if (this.#segments === 0) return;
    this.#chunks.dropSegments(this.name);
    this.#segments = 0;
  }

  #chunkBytes(index: number): Uint8Array {
    const { chunkSize } = this.#chunks;
    const bytes = new Uint8Array(
      Math.min(chunkSize, this.#size - index * chunkSize),
    );
    this.read(bytes, index * chunkSize);
    return bytes;
  }

  #stagedPage(page: number): Uint8Array | undefined {
    const perChunk = this.#chunks.chunkSize / PAGE;
    const staged = this.#staged.get(Math.floor(page / perChunk));
    const own = bit(page, perChunk);
    if (!staged || (staged.pageBits & own) === 0) return undefined;
    const before = staged.pageBits & (own - 1);
    let rank = 0;
    for (let rest = before; rest !== 0; rest &= rest - 1) rank++;
    return this.#chunks
      .readStaged(this.name, staged)
      .subarray(rank * PAGE, (rank + 1) * PAGE);
  }

  #readStored(dest: Uint8Array, from: number, to: number): void {
    if (from >= to) return;
    const { chunkSize } = this.#chunks;
    const index = Math.floor(from / chunkSize);
    const chunk = this.#chunks.read(this.name, index);
    if (!chunk) return;
    const base = index * chunkSize;
    dest.set(chunk.subarray(from - base, Math.min(to - base, chunk.length)));
  }
}
