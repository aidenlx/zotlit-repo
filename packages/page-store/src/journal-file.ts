import type { FileBody } from "./memory-file.ts";
import type { StoredFile } from "./stored-file.ts";

const RECORD_EDGE = 4;
const MIN_PAGE = 512;
const ZERO_HEADER = 28;

/**
 * SQLite writes each journal record as a 4-byte page number and the page
 * before the change. A record of the rollback journal also has a 4-byte
 * checksum at its end.
 *
 * SQLite ends the main journal at the end of each write transaction, a commit
 * or a rollback: a truncate to 0 bytes, a write of 28 zero bytes at offset 0,
 * or a delete (`pager_end_transaction` and `zeroJournalHdr` in SQLite
 * `src/pager.c`). It does none of these in an open transaction.
 */
export class JournalFile implements FileBody {
  readonly #db: StoredFile;
  readonly #bytes: StoredFile;
  readonly #main: boolean;
  readonly #at: number[] = [];
  readonly #page: number[] = [];
  readonly #tail: (number | undefined)[] = [];
  #pageSize = 0;
  #trailingWord:
    | { readonly offset: number; readonly bytes: Uint8Array }
    | undefined;
  #size = 0;
  #endedTransactions: number;
  #stored = new Uint8Array(0);

  constructor(
    db: StoredFile,
    bytes: StoredFile,
    { main }: { readonly main: boolean },
  ) {
    this.#db = db;
    this.#bytes = bytes;
    this.#main = main;
    this.#endedTransactions = db.endedTransactions;
  }

  get size(): number {
    return this.#size;
  }

  read(dest: Uint8Array, offset: number): number {
    this.#dropRecordsAfterTransaction();
    this.#bytes.read(dest, offset);
    const end = offset + dest.length;
    const target = { dest, offset };
    if (this.#trailingWord)
      overlay(target, this.#trailingWord.offset, this.#trailingWord.bytes);
    for (let record = this.#first(offset); record < this.#at.length; record++) {
      const at = this.#at[record]!;
      if (at - RECORD_EDGE >= end) break;
      overlay(target, at - RECORD_EDGE, bigEndian(this.#page[record]!));
      overlay(target, at, this.#storedPage(this.#page[record]!));
      const sum = this.#tail[record];
      if (sum !== undefined)
        overlay(target, at + this.#pageSize, bigEndian(sum));
    }
    return Math.max(0, Math.min(dest.length, this.#size - offset));
  }

  write(src: Uint8Array, offset: number): void {
    if (
      this.#main &&
      offset === 0 &&
      src.length === ZERO_HEADER &&
      src.every((byte) => byte === 0)
    ) {
      this.#db.endTransaction();
      this.#dropRecordsAfterTransaction();
      this.#trailingWord = undefined;
      return;
    }
    this.#dropRecordsAfterTransaction();
    this.#db.holdJournal(this.#bytes);
    const end = offset + src.length;
    if (this.#isRecordPage(src, offset)) {
      this.#at.push(offset);
      this.#page.push(readBigEndian(this.#trailingWord!.bytes));
      this.#tail.push(undefined);
      this.#pageSize = src.length;
      this.#trailingWord = undefined;
    } else {
      this.#settleTrailingWord();
      this.#materialize(offset, end);
      if (src.length === RECORD_EDGE && offset >= this.#recordsEnd())
        this.#trailingWord = { offset, bytes: src.slice() };
      else this.#bytes.write(src, offset);
    }
    this.#size = Math.max(this.#size, end);
  }

  truncate(size: number): void {
    if (this.#main && size === 0) this.#db.endTransaction();
    this.#dropRecordsAfterTransaction();
    if (
      this.#trailingWord &&
      this.#trailingWord.offset < size &&
      this.#trailingWord.offset + RECORD_EDGE > size
    )
      this.#settleTrailingWord();
    this.#materialize(size, size);
    this.#bytes.truncate(size);
    let kept = this.#at.length;
    while (kept > 0 && this.#at[kept - 1]! - RECORD_EDGE >= size) kept--;
    this.#at.length = this.#page.length = this.#tail.length = kept;
    if (this.#trailingWord && this.#trailingWord.offset >= size)
      this.#trailingWord = undefined;
    this.#size = size;
  }

  commit(): void {}

  #isRecordPage(src: Uint8Array, offset: number): boolean {
    const pending = this.#trailingWord;
    if (
      !pending ||
      pending.offset !== offset - RECORD_EDGE ||
      src.length < MIN_PAGE ||
      (src.length & (src.length - 1)) !== 0 ||
      (this.#pageSize !== 0 && src.length !== this.#pageSize) ||
      offset - RECORD_EDGE < this.#recordsEnd()
    )
      return false;
    const page = readBigEndian(pending.bytes);
    if (page < 1) return false;
    const stored = this.#storedPageOfSize(page, src.length);
    for (let at = 0; at < src.length; at++)
      if (src[at] !== stored[at]) return false;
    return true;
  }

  #storedPage(page: number): Uint8Array {
    return this.#storedPageOfSize(page, this.#pageSize);
  }

  #storedPageOfSize(page: number, size: number): Uint8Array {
    if (this.#stored.length !== size) this.#stored = new Uint8Array(size);
    this.#db.readCommitted(this.#stored, (page - 1) * size);
    return this.#stored;
  }

  #end(record: number): number {
    return (
      this.#at[record]! +
      this.#pageSize +
      (this.#tail[record] === undefined ? 0 : RECORD_EDGE)
    );
  }

  #recordsEnd(): number {
    return this.#at.length === 0 ? 0 : this.#end(this.#at.length - 1);
  }

  #first(offset: number): number {
    let low = 0;
    let high = this.#at.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#end(middle) <= offset) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  #settleTrailingWord(): void {
    const pending = this.#trailingWord;
    if (!pending) return;
    const last = this.#at.length - 1;
    if (
      last >= 0 &&
      this.#tail[last] === undefined &&
      pending.offset === this.#end(last)
    )
      this.#tail[last] = readBigEndian(pending.bytes);
    else this.#bytes.write(pending.bytes, pending.offset);
    this.#trailingWord = undefined;
  }

  #materialize(from: number, to: number): void {
    const first = this.#first(from);
    let count = 0;
    while (
      first + count < this.#at.length &&
      this.#at[first + count]! - RECORD_EDGE < to
    ) {
      const record = first + count;
      const at = this.#at[record]!;
      this.#bytes.write(bigEndian(this.#page[record]!), at - RECORD_EDGE);
      this.#bytes.write(this.#storedPage(this.#page[record]!).slice(), at);
      const sum = this.#tail[record];
      if (sum !== undefined)
        this.#bytes.write(bigEndian(sum), at + this.#pageSize);
      count++;
    }
    this.#at.splice(first, count);
    this.#page.splice(first, count);
    this.#tail.splice(first, count);
  }

  #dropRecordsAfterTransaction(): void {
    if (this.#endedTransactions === this.#db.endedTransactions) return;
    this.#endedTransactions = this.#db.endedTransactions;
    this.#at.length = this.#page.length = this.#tail.length = 0;
  }
}

function readBigEndian(bytes: Uint8Array): number {
  return new DataView(bytes.buffer, bytes.byteOffset, RECORD_EDGE).getUint32(0);
}

function bigEndian(value: number): Uint8Array {
  const bytes = new Uint8Array(RECORD_EDGE);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function overlay(
  { dest, offset }: { readonly dest: Uint8Array; readonly offset: number },
  at: number,
  bytes: Uint8Array,
): void {
  const from = Math.max(offset, at);
  const to = Math.min(offset + dest.length, at + bytes.length);
  if (from < to) dest.set(bytes.subarray(from - at, to - at), from - offset);
}
