import type { ChunkStore, StagedAt } from "./chunk-store.ts";
import { PAGE } from "./chunk-store.ts";
import type { FileBody } from "./memory-file.ts";

interface StagedPages extends StagedAt {
  readonly slotPages: number;
  readonly livePages: number;
}

const PAGES_OF_SHORT_COMMIT = 256;

const bit = (page: number, perChunk: number) => 1 << (page % perChunk);

export class StoredFile {
  readonly name: string;
  readonly #chunks: ChunkStore;
  readonly #dirty = new Map<number, Uint8Array>();
  readonly #staged = new Map<number, StagedPages>();
  readonly #chunksOfSegment = new Map<number, number>();
  #endedSegments: number[] = [];
  readonly #prepared = new Map<number, StagedAt>();
  #segments = 0;
  #size: number;
  #storedSize: number;
  #kept: number;
  #endedTransactions = 0;
  readonly #journals = new Set<StoredFile>();
  #lastCommitRead:
    | { readonly offset: number; readonly bytes: Uint8Array }
    | undefined;

  constructor(name: string, size: number, chunks: ChunkStore) {
    this.name = name;
    this.#chunks = chunks;
    this.#size = this.#storedSize = this.#kept = size;
  }

  get size(): number {
    return this.#size;
  }

  get endedTransactions(): number {
    return this.#endedTransactions;
  }

  get inTransaction(): boolean {
    return this.#journals.size > 0;
  }

  holdJournal(bytes: StoredFile): void {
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
    this.#lastCommitRead = undefined;
    this.#readLastCommit(dest, offset);
    this.#lastCommitRead = { offset, bytes: dest.slice() };
  }

  lastCommit(): FileBody {
    const refuse = () => {
      throw new Error(`a read-only connection writes to ${this.name}`);
    };
    const size = () => this.#storedSize;
    return {
      get size() {
        return size();
      },
      read: (dest, offset) => this.#readLastCommit(dest, offset),
      write: refuse,
      truncate: refuse,
      commit: () => undefined,
    };
  }

  #readLastCommit(dest: Uint8Array, offset: number): number {
    dest.fill(0);
    const end = Math.min(offset + dest.length, this.#storedSize);
    const { chunkSize } = this.#chunks;
    for (let at = offset; at < end;) {
      const next = Math.min((Math.floor(at / chunkSize) + 1) * chunkSize, end);
      this.#readStored(dest.subarray(at - offset), at, next);
      at = next;
    }
    return Math.max(0, end - offset);
  }

  write(src: Uint8Array, offset: number): void {
    const end = offset + src.length;
    if (this.#writesLastCommit(src, offset)) {
      for (let page = offset / PAGE; page * PAGE < end; page++)
        this.#revert(page);
      return;
    }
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
      this.#prepared.delete(this.#chunkOf(page));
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
      let { livePages } = staged;
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++)
        if (page * PAGE >= size || page === edge)
          livePages &= ~bit(page, perChunk);
      if (livePages === 0) this.#unstage(index);
      else if (livePages !== staged.livePages)
        this.#staged.set(index, { ...staged, livePages });
    }
    for (const page of this.#dirty.keys()) {
      if (page * PAGE < size) continue;
      this.#dirty.delete(page);
      this.#chunks.dirty(this, -PAGE);
    }
    for (const index of this.#prepared.keys())
      if (index >= this.#chunkOf(edge)) this.#prepared.delete(index);
    this.#dirty.get(edge)?.fill(0, size % PAGE);
    this.#size = size;
    this.#kept = Math.min(this.#kept, size);
  }

  endTransaction(): void {
    this.#commit([this, ...this.#journals]);
    for (const bytes of this.#journals) bytes.#forget();
    this.#journals.clear();
    this.#endedTransactions++;
  }

  commit(): void {
    const changesPages = this.#dirty.size > 0 || this.#staged.size > 0;
    try {
      this.#commit([this]);
    } catch (error) {
      if (changesPages) throw error;
    }
  }

  rollBack(): void {
    const files = [this, ...this.#journals];
    for (const file of files) file.#forget();
    this.#chunks.dropSegments(
      files.filter((file) => file.#segments > 0).map((file) => file.name),
    );
    for (const file of files) file.#segments = 0;
    this.#journals.clear();
    this.#endedTransactions++;
  }

  prepareCommit(): boolean {
    if (this.#segments === 0 && this.#dirty.size <= PAGES_OF_SHORT_COMMIT)
      return false;
    const left = new Set(this.#staged.keys());
    for (const page of this.#dirty.keys()) left.add(this.#chunkOf(page));
    for (const index of this.#prepared.keys()) left.delete(index);
    if (left.size === 0) {
      if (this.#endedSegments.length === 0) return false;
      this.#chunks.endSegments(this.name, this.#endedSegments);
      this.#endedSegments = [];
      return true;
    }
    const places = this.#chunks.stageNextStep(
      this.name,
      left.values().map((index) => ({ index, bytes: this.#chunkBytes(index) })),
      this.#endedSegments,
    );
    this.#segments++;
    this.#endedSegments = [];
    const perChunk = this.#chunks.chunkSize / PAGE;
    for (const { index, ...place } of places) {
      this.#prepared.set(index, place);
      const pages = Math.min(
        perChunk,
        Math.ceil(this.#size / PAGE) - index * perChunk,
      );
      this.#stage(index, place, (1 << pages) - 1);
      this.#dropDirty(index);
    }
    return true;
  }

  spill(bytes: number): void {
    const { chunksPerSegment } = this.#chunks;
    const perChunk = this.#chunks.chunkSize / PAGE;
    const group = new Map<number, { slotPages: number; bytes: Uint8Array }>();
    let freed = 0;
    for (const first of this.#dirty.keys()) {
      if (freed >= bytes || group.size === chunksPerSegment) break;
      const index = Math.floor(first / perChunk);
      if (group.has(index)) continue;
      const pages: Uint8Array[] = [];
      let slotPages = 0;
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++) {
        const dirty = this.#dirty.get(page);
        if (dirty) freed += PAGE;
        const bytes = dirty ?? this.#stagedPage(page)?.slice();
        if (!bytes) continue;
        pages.push(bytes);
        slotPages |= bit(page, perChunk);
      }
      const joined = new Uint8Array(pages.length * PAGE);
      for (const [at, bytes] of pages.entries()) joined.set(bytes, at * PAGE);
      group.set(index, { slotPages, bytes: joined });
    }
    const places = this.#chunks.stage(
      this.name,
      Array.from(group.values(), ({ bytes }) => bytes),
      this.#endedSegments,
    );
    this.#segments++;
    this.#endedSegments = [];
    for (const [slot, [index, { slotPages }]] of [...group].entries()) {
      this.#dropDirty(index);
      this.#stage(index, places[slot]!, slotPages);
    }
  }

  #dropDirty(index: number): void {
    const perChunk = this.#chunks.chunkSize / PAGE;
    for (let page = index * perChunk; page < (index + 1) * perChunk; page++)
      if (this.#dirty.delete(page)) this.#chunks.dirty(this, -PAGE);
  }

  #stage(index: number, place: StagedAt, slotPages: number): void {
    this.#unstage(index);
    this.#staged.set(index, { ...place, slotPages, livePages: slotPages });
    const chunks = this.#chunksOfSegment.get(place.segment) ?? 0;
    this.#chunksOfSegment.set(place.segment, chunks + 1);
  }

  #unstage(index: number): void {
    const staged = this.#staged.get(index);
    if (!staged) return;
    this.#staged.delete(index);
    const chunks = this.#chunksOfSegment.get(staged.segment)! - 1;
    this.#chunksOfSegment.set(staged.segment, chunks);
    if (chunks > 0) return;
    this.#chunksOfSegment.delete(staged.segment);
    this.#endedSegments.push(staged.segment);
  }

  #commit(files: readonly StoredFile[]): void {
    const { chunkSize } = this.#chunks;
    const shrunk = this.#kept < this.#storedSize;
    const ending = files.filter((file) => file.#segments > 0);
    const changed = new Set(
      Array.from(this.#dirty.keys(), (page) => this.#chunkOf(page)),
    );
    if (shrunk && this.#kept % chunkSize !== 0)
      changed.add(Math.floor(this.#kept / chunkSize));
    for (const index of this.#staged.keys()) changed.delete(index);
    for (const index of this.#prepared.keys()) changed.delete(index);
    if (
      changed.size === 0 &&
      this.#staged.size === 0 &&
      !shrunk &&
      this.#size === this.#storedSize &&
      ending.length === 0
    )
      return;
    try {
      this.#chunks.commit(this.name, {
        endsSegmentsOf: ending.map((file) => file.name),
        prepared: this.#prepared,
        chunks: Iterator.from([this.#staged.keys(), changed.values()])
          .flatMap((indexes) => indexes)
          .filter((index) => !this.#prepared.has(index))
          .map((index) => ({ index, bytes: this.#chunkBytes(index) })),
        deleteFrom: shrunk ? Math.ceil(this.#kept / chunkSize) : undefined,
        size: this.#size === this.#storedSize ? undefined : this.#size,
      });
    } catch (error) {
      this.#forget();
      throw error;
    }
    for (const file of ending) file.#segments = 0;
    this.#storedSize = this.#kept = this.#size;
    this.#lastCommitRead = undefined;
    this.#forget();
  }

  #writesLastCommit(src: Uint8Array, offset: number): boolean {
    const read = this.#lastCommitRead;
    if (
      read?.offset !== offset ||
      read.bytes.length !== src.length ||
      offset % PAGE !== 0 ||
      src.length % PAGE !== 0 ||
      offset + src.length > this.#kept
    )
      return false;
    for (let at = 0; at < src.length; at++)
      if (src[at] !== read.bytes[at]) return false;
    return true;
  }

  #chunkOf(page: number): number {
    return Math.floor((page * PAGE) / this.#chunks.chunkSize);
  }

  #revert(page: number): void {
    this.#prepared.delete(this.#chunkOf(page));
    if (this.#dirty.delete(page)) this.#chunks.dirty(this, -PAGE);
    const perChunk = this.#chunks.chunkSize / PAGE;
    const index = Math.floor(page / perChunk);
    const staged = this.#staged.get(index);
    if (!staged) return;
    const livePages = staged.livePages & ~bit(page, perChunk);
    if (livePages === 0) this.#unstage(index);
    else this.#staged.set(index, { ...staged, livePages });
  }

  #forget(): void {
    this.#chunks.dirty(this, -this.#dirty.size * PAGE);
    this.#dirty.clear();
    this.#staged.clear();
    this.#chunksOfSegment.clear();
    this.#endedSegments = [];
    this.#prepared.clear();
    this.#size = this.#kept = this.#storedSize;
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
    if (!staged || (staged.livePages & own) === 0) return undefined;
    const before = staged.slotPages & (own - 1);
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
