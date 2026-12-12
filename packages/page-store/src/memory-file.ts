import { PAGE } from "./chunk-store.ts";

export interface FileBody {
  readonly size: number;
  read(dest: Uint8Array, offset: number): number;
  write(src: Uint8Array, offset: number): void;
  truncate(size: number): void;
  commit(): void;
}

export interface MemoryFileOptions {
  readonly hold?: (bytes: number) => void;
  readonly blockSize?: number;
}

export class MemoryFile implements FileBody {
  readonly #blocks = new Map<number, Uint8Array>();
  readonly #hold: (bytes: number) => void;
  readonly #block: number;
  size = 0;

  constructor({
    hold = () => undefined,
    blockSize = PAGE,
  }: MemoryFileOptions = {}) {
    this.#hold = hold;
    this.#block = blockSize;
  }

  read(dest: Uint8Array, offset: number): number {
    const read = Math.max(0, Math.min(dest.length, this.size - offset));
    dest.fill(0);
    for (let at = 0; at < read;) {
      const block = Math.floor((offset + at) / this.#block);
      const start = (offset + at) % this.#block;
      const length = Math.min(this.#block - start, read - at);
      const bytes = this.#blocks.get(block);
      if (bytes) dest.set(bytes.subarray(start, start + length), at);
      at += length;
    }
    return read;
  }

  write(src: Uint8Array, offset: number): void {
    for (let at = 0; at < src.length;) {
      const block = Math.floor((offset + at) / this.#block);
      const start = (offset + at) % this.#block;
      const length = Math.min(this.#block - start, src.length - at);
      const piece = src.subarray(at, at + length);
      let bytes = this.#blocks.get(block);
      if (!bytes && piece.some((byte) => byte !== 0)) {
        this.#blocks.set(block, (bytes = new Uint8Array(this.#block)));
        this.#hold(this.#block);
      }
      bytes?.set(piece, start);
      at += length;
    }
    this.size = Math.max(this.size, offset + src.length);
  }

  truncate(size: number): void {
    for (const block of this.#blocks.keys())
      if (block * this.#block >= size) {
        this.#blocks.delete(block);
        this.#hold(-this.#block);
      }
    this.#blocks
      .get(Math.floor(size / this.#block))
      ?.fill(0, size % this.#block);
    this.size = size;
  }

  commit(): void {}
}
