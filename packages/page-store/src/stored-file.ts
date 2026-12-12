import type { ChunkStore, StagedAt } from "./chunk-store.ts";
import { PAGE } from "./chunk-store.ts";

interface StagedPages {
  readonly at: StagedAt;
  readonly pageBits: number;
}

const bit = (page: number, perChunk: number) => 1 << (page % perChunk);

export class StoredFile {
  readonly name: string;
  readonly #chunks: ChunkStore;
  readonly #dirty = new Map<number, Uint8Array>();
  readonly #staged = new Map<number, StagedPages>();
  #segments = 0;
  #size: number;
  #storedSize: number;
  #kept: number;
  #commits = 0;

  constructor(name: string, size: number, chunks: ChunkStore) {
    this.name = name;
    this.#chunks = chunks;
    this.#size = this.#storedSize = this.#kept = size;
  }

  get size(): number {
    return this.#size;
  }

  get commits(): number {
    return this.#commits;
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

  write(src: Uint8Array, offset: number): void {
    const end = offset + src.length;
    for (let at = offset; at < end;) {
      const page = Math.floor(at / PAGE);
      const start = page * PAGE;
      const next = Math.min(start + PAGE, end);
      let bytes = this.#dirty.get(page);
      if (bytes) {
        this.#dirty.delete(page);
      } else {
        bytes = new Uint8Array(PAGE);
        if (at > start || next < start + PAGE) this.read(bytes, start);
        this.#chunks.dirty(PAGE);
      }
      this.#dirty.set(page, bytes);
      bytes.set(src.subarray(at - offset, next - offset), at - start);
      at = next;
    }
    this.#size = Math.max(this.#size, end);
    if (this.#chunks.mustSpill()) this.#spill();
  }

  truncate(size: number): void {
    const perChunk = this.#chunks.chunkSize / PAGE;
    const edge = Math.floor(size / PAGE);
    if (size % PAGE !== 0 && !this.#dirty.has(edge)) {
      const staged = this.#stagedPage(edge);
      if (staged) {
        this.#dirty.set(edge, staged.slice());
        this.#chunks.dirty(PAGE);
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
      this.#chunks.dirty(-PAGE);
    }
    this.#dirty.get(edge)?.fill(0, size % PAGE);
    this.#size = size;
    this.#kept = Math.min(this.#kept, size);
  }

  commit(): void {
    const { chunkSize } = this.#chunks;
    const shrunk = this.#kept < this.#storedSize;
    if (
      this.#dirty.size === 0 &&
      this.#staged.size === 0 &&
      !shrunk &&
      this.#size === this.#storedSize
    )
      return;
    const changed = new Set(
      Array.from(this.#dirty.keys(), (page) =>
        Math.floor((page * PAGE) / chunkSize),
      ),
    );
    if (shrunk && this.#kept % chunkSize !== 0)
      changed.add(Math.floor(this.#kept / chunkSize));
    const staged = [...this.#staged]
      .toSorted(([, a], [, b]) =>
        a.at.segment === b.at.segment
          ? a.at.start - b.at.start
          : a.at.segment - b.at.segment,
      )
      .map(([index]) => index);
    for (const index of staged) changed.delete(index);
    this.#chunks.commit(this.name, {
      deletesSegments: this.#segments > 0,
      chunks: Iterator.from([...staged, ...changed]).map((index) => ({
        index,
        bytes: this.#chunkBytes(index),
      })),
      deleteFrom: shrunk ? Math.ceil(this.#kept / chunkSize) : undefined,
      size: this.#size === this.#storedSize ? undefined : this.#size,
    });
    this.#chunks.dirty(-this.#dirty.size * PAGE);
    this.#dirty.clear();
    this.#staged.clear();
    this.#segments = 0;
    this.#storedSize = this.#kept = this.#size;
    this.#commits++;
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
      .readStaged(this.name, staged.at)
      .subarray(rank * PAGE, (rank + 1) * PAGE);
  }

  #spill(): void {
    const { chunksPerSegment } = this.#chunks;
    const perChunk = this.#chunks.chunkSize / PAGE;
    let group: { index: number; pageBits: number; bytes: Uint8Array }[] = [];
    const stage = () => {
      const places = this.#chunks.stage(
        this.name,
        this.#segments++,
        group.map(({ bytes }) => bytes),
      );
      for (const [slot, { index, pageBits }] of group.entries())
        this.#staged.set(index, { at: places[slot]!, pageBits });
      group = [];
    };
    for (const first of this.#dirty.keys()) {
      if (!this.#chunks.aboveSpillTarget()) break;
      const index = Math.floor(first / perChunk);
      const pages: Uint8Array[] = [];
      let pageBits = 0;
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++) {
        const bytes = this.#dirty.get(page) ?? this.#stagedPage(page)?.slice();
        if (!bytes) continue;
        pages.push(bytes);
        pageBits |= bit(page, perChunk);
      }
      const joined = new Uint8Array(pages.length * PAGE);
      for (const [at, bytes] of pages.entries()) joined.set(bytes, at * PAGE);
      group.push({ index, pageBits, bytes: joined });
      for (let page = index * perChunk; page < (index + 1) * perChunk; page++)
        if (this.#dirty.delete(page)) this.#chunks.dirty(-PAGE);
      this.#staged.delete(index);
      if (group.length === chunksPerSegment) stage();
    }
    if (group.length > 0) stage();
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
