import { Schema } from "effect";

import type { SortKey } from "./fields.ts";
import type { FilterValue } from "./filter-values.ts";
import type { GroupValue, ProjectionValue } from "./request.ts";

export class ItemQueryMemoryLimit extends Schema.TaggedError<
  ItemQueryMemoryLimit,
  { readonly brand: unique symbol }
>()("ItemQueryMemoryLimit", {}) {
  override get message() {
    return "The query stopped because its lists and text exceeded the memory budget.";
  }
}

// Same-run heap deltas in workerd and a Chrome Web Worker at 50k–200k
// entries: 4 B/slot, 2 B/wide unit, 13–19 B/index entry.
const bytesPerUnit = {
  surrogate: 64,
  slot: 16,
  list: 16,
  text: 4,
  entry: 96,
  record: 192,
  group: 768,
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
  #row = 0;
  #stored?: WeakMap<object, FilterValue>;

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
    // NFKD can expand one character into 18.
    const chunkSize = 64;
    this.charge("text", Math.min(chunkSize + 1, text.length) * 18);
    let units = 0;
    let previous = "";
    let width = 0;
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + chunkSize, text.length);
      if (
        end < text.length &&
        text.charCodeAt(end - 1) >= 0xd800 &&
        text.charCodeAt(end - 1) <= 0xdbff
      )
        end++;
      const chunk = text.slice(start, end);
      if (chunk !== previous) {
        width = chunk.normalize("NFKD").length;
        previous = chunk;
      }
      units += width;
      start = end;
    }
    this.charge("normalized", units + Math.ceil(units / 30));
  }

  retainGroup(value: GroupValue) {
    this.#retain(
      bytesPerUnit.group +
        (typeof value === "string" ? bytesPerUnit.text * value.length : 0),
    );
  }

  fitsMatches(rows: number, keys: number, grouped: boolean) {
    const match = bytesPerUnit.record + bytesPerUnit.slot * keys;
    return (
      rows * (grouped ? match + bytesPerUnit.group : match) <= this.#available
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

  get scratch() {
    return this.#scratch;
  }

  releaseScratch(mark = 0) {
    this.#available += this.#scratch - mark;
    this.#scratch = mark;
  }

  finishStep(mark: number, result: FilterValue | ProjectionValue) {
    const spent = this.#scratch - mark;
    if (spent === 0) return;
    const kept = valueBytes(result, spent);
    if (kept < spent) this.releaseScratch(mark + kept);
  }

  keepForRow(mark: number) {
    this.#row += this.#scratch - mark;
    this.#scratch = mark;
  }

  stored(key: object, read: () => FilterValue): FilterValue {
    const known = this.#stored?.get(key);
    if (known !== undefined) return known;
    const mark = this.#scratch;
    this.charge("entry", 1);
    const value = read();
    (this.#stored ??= new WeakMap()).set(key, value);
    this.keepForRow(mark);
    return value;
  }

  releaseRow() {
    this.#available += this.#row;
    this.#row = 0;
    this.#stored = undefined;
  }
}

function valueBytes(
  value: FilterValue | ProjectionValue,
  bound: number,
): number {
  if (typeof value === "string") return 32 + bytesPerUnit.text * value.length;
  if (value === null || typeof value !== "object") return 0;
  if (!Array.isArray(value)) return bound;
  let bytes = 64 + bytesPerUnit.slot * value.length;
  const entries: readonly (FilterValue | ProjectionValue)[] = value;
  for (const entry of entries) {
    if (bytes >= bound) break;
    bytes += valueBytes(entry, bound - bytes);
  }
  return bytes;
}

function matchBytes(keys: readonly SortKey[]) {
  let bytes = bytesPerUnit.record + bytesPerUnit.slot * keys.length;
  for (const key of keys)
    if (typeof key === "string") bytes += bytesPerUnit.text * key.length;
  return bytes;
}
