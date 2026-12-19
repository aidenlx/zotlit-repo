import { Schema } from "effect";

import type { FilterValue } from "./filter-values.ts";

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
  part: 48,
  fragment: 32,
  match: 128,
  normalized: 2,
  reference: 256,
};

export class MemoryBudget {
  #available: number;
  #scratch = 0;
  #cached = 0;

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
    if (bytes > this.#available) throw ItemQueryMemoryLimit.make({});
    this.#available -= bytes;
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

  get scratch() {
    return this.#scratch;
  }

  releaseScratch(mark = 0) {
    this.#available += this.#scratch - mark;
    this.#scratch = mark;
  }

  finishStep(mark: number, result: FilterValue, cached: boolean) {
    const spent = this.#scratch - mark;
    if (spent === 0) return;
    const kept = valueBytes(result, spent);
    if (kept < spent) this.releaseScratch(mark + kept);
    if (cached) {
      this.#cached += Math.min(kept, spent);
      this.#scratch = mark;
    }
  }

  keepFormulaText(length: number) {
    const kept = Math.min(this.#cached, 32 + bytesPerUnit.text * length);
    this.#cached -= kept;
    this.#scratch += kept;
  }

  releaseRow() {
    this.#available += this.#cached;
    this.#cached = 0;
  }
}

function valueBytes(value: FilterValue, bound: number): number {
  if (typeof value === "string") return 32 + bytesPerUnit.text * value.length;
  if (value === null || typeof value !== "object") return 0;
  if (!Array.isArray(value)) return bound;
  let bytes = 64 + bytesPerUnit.slot * value.length;
  const entries: readonly FilterValue[] = value;
  for (const entry of entries) {
    if (bytes >= bound) break;
    bytes += valueBytes(entry, bound - bytes);
  }
  return bytes;
}
