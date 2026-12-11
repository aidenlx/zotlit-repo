import type { ChunkStore } from "./chunk-store.ts";
import { PAGE } from "./chunk-store.ts";

/**
 * A database file of the page store. Written pages stay in memory until
 * `commit`, which puts each changed chunk in one transaction of the row store.
 */
export class StoredFile {
  readonly name: string;
  readonly #chunks: ChunkStore;
  readonly #dirty = new Map<number, Uint8Array>();
  #size: number;
  #storedSize: number;
  #kept: number;

  constructor(name: string, size: number, chunks: ChunkStore) {
    this.name = name;
    this.#chunks = chunks;
    this.#size = this.#storedSize = this.#kept = size;
  }

  get size(): number {
    return this.#size;
  }

  read(dest: Uint8Array, offset: number): number {
    dest.fill(0);
    const end = Math.min(offset + dest.length, this.#size);
    for (let at = offset; at < end;) {
      const page = Math.floor(at / PAGE);
      const next = Math.min((page + 1) * PAGE, end);
      const dirty = this.#dirty.get(page);
      if (dirty) {
        dest.set(
          dirty.subarray(at - page * PAGE, next - page * PAGE),
          at - offset,
        );
      } else {
        this.#readStored(
          dest.subarray(at - offset),
          at,
          Math.min(next, this.#kept),
        );
      }
      at = next;
    }
    return Math.max(0, end - offset);
  }

  write(src: Uint8Array, offset: number): void {
    const end = offset + src.length;
    for (let at = offset; at < end;) {
      const page = Math.floor(at / PAGE);
      const start = page * PAGE;
      const next = Math.min(start + PAGE, end);
      let bytes = this.#dirty.get(page);
      if (!bytes) {
        bytes = new Uint8Array(PAGE);
        if (at > start || next < start + PAGE) this.read(bytes, start);
        this.#dirty.set(page, bytes);
        this.#chunks.dirty(PAGE);
      }
      bytes.set(src.subarray(at - offset, next - offset), at - start);
      at = next;
    }
    this.#size = Math.max(this.#size, end);
  }

  truncate(size: number): void {
    for (const page of this.#dirty.keys()) {
      if (page * PAGE < size) continue;
      this.#dirty.delete(page);
      this.#chunks.dirty(-PAGE);
    }
    this.#dirty.get(Math.floor(size / PAGE))?.fill(0, size % PAGE);
    this.#size = size;
    this.#kept = Math.min(this.#kept, size);
  }

  commit(): void {
    const { chunkSize } = this.#chunks;
    const shrunk = this.#kept < this.#storedSize;
    if (this.#dirty.size === 0 && !shrunk && this.#size === this.#storedSize)
      return;
    const indices = new Set(
      Array.from(this.#dirty.keys(), (page) =>
        Math.floor((page * PAGE) / chunkSize),
      ),
    );
    if (shrunk && this.#kept % chunkSize !== 0)
      indices.add(Math.floor(this.#kept / chunkSize));
    const chunks = Array.from(indices, (index) => {
      const bytes = new Uint8Array(
        Math.min(chunkSize, this.#size - index * chunkSize),
      );
      this.read(bytes, index * chunkSize);
      return { index, bytes };
    });
    this.#chunks.commit(this.name, {
      chunks,
      deleteFrom: shrunk ? Math.ceil(this.#kept / chunkSize) : undefined,
      size: this.#size === this.#storedSize ? undefined : this.#size,
    });
    this.#chunks.dirty(-this.#dirty.size * PAGE);
    this.#dirty.clear();
    this.#storedSize = this.#kept = this.#size;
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
