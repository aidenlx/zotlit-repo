import { Schema } from "effect";

import type { SortKey } from "./fields.ts";
import type { GroupValue } from "./request.ts";

export class ItemQueryMemoryLimit extends Schema.TaggedError<
  ItemQueryMemoryLimit,
  { readonly brand: unique symbol }
>()("ItemQueryMemoryLimit", {}) {
  override get message() {
    return "The query stopped because its lists and text exceeded the memory budget.";
  }
}

// Same-run heap deltas in workerd and a Chrome Web Worker at 50k–200k
// entries: 4 B/slot, 2 B/wide unit, 13–19 B/index entry. Allow for
// uncompressed pointers, growing buffers, and a copy when flattening text.
const bytesPerUnit = {
  surrogate: 64,
  slot: 16,
  list: 16,
  text: 4,
  entry: 96,
  record: 192,
  temporal: 256,
  trieNode: 384,
  part: 48,
  fragment: 32,
  match: 128,
  normalized: 2,
  reference: 256,
};

export class MemoryBudget {
  #available: number;
  #scratch = 0;

  constructor(limit: number) {
    this.#available = limit;
  }

  charge(
    ...[kind, value]:
      | [keyof typeof bytesPerUnit | "depth", number]
      | ["fold", string]
  ) {
    if (kind === "depth") {
      if (value >= 128) throw ItemQueryMemoryLimit.make({});
      return;
    }
    if (kind === "fold") {
      this.#fold(value);
      return;
    }
    const header = kind === "list" ? 64 : kind === "text" ? 32 : 0;
    const bytes = header + bytesPerUnit[kind] * value;
    this.#retain(bytes);
    this.#scratch += bytes;
  }

  #fold(text: string) {
    if (/^\p{ASCII}*$/u.test(text)) {
      this.charge("text", text.length);
      return;
    }
    // NFKD can expand one character into 18. Measure in bounded pieces
    // without splitting a surrogate pair before normalizing the full text.
    const step = 64;
    this.charge("text", Math.min(step + 1, text.length) * 18);
    let units = 0;
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + step, text.length);
      if (
        end < text.length &&
        text.charCodeAt(end - 1) >= 0xd800 &&
        text.charCodeAt(end - 1) <= 0xdbff
      )
        end++;
      units += text.slice(start, end).normalize("NFKD").length;
      start = end;
    }
    this.charge("normalized", units + Math.ceil(units / 30));
  }

  retainGroup(value: GroupValue) {
    this.#retain(
      768 + (typeof value === "string" ? bytesPerUnit.text * value.length : 0),
    );
  }

  retainMatch(keys: readonly SortKey[]) {
    this.#retain(matchBytes(keys));
  }

  dropMatch(keys: readonly SortKey[]) {
    this.#available += matchBytes(keys);
  }

  #retain(bytes: number) {
    if (bytes > this.#available) throw ItemQueryMemoryLimit.make({});
    this.#available -= bytes;
  }

  // Scan expressions expire after each row. Projected rows live until the consumer takes their chunk.
  endRow() {
    this.#available += this.#scratch;
    this.#scratch = 0;
  }
}

function matchBytes(keys: readonly SortKey[]) {
  let bytes = bytesPerUnit.record + bytesPerUnit.slot * keys.length;
  for (const key of keys)
    if (typeof key === "string") bytes += bytesPerUnit.text * key.length;
  return bytes;
}
