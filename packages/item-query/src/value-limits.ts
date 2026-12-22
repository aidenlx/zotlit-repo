import { Schema } from "effect";

import { searchFold } from "@zotlit/shared/search-fold";

import { isError } from "./filter-error.ts";
import type { FilterValue } from "./filter-values.ts";

export class ItemQueryMemoryLimit extends Schema.TaggedError<
  ItemQueryMemoryLimit,
  { readonly brand: unique symbol }
>()("ItemQueryMemoryLimit", {}) {
  override get message() {
    return "The query stopped because a list or text value exceeded the memory limit.";
  }
}

export const GROWTH_OPERATIONS = [
  "function.list",
  "string.repeat",
  "string.lower",
  "string.fold",
  "string.title",
  "string.split",
  "string.replace",
  "list.flat",
  "list.join",
  "list.map",
  "any.toString",
  "list literal",
  "list + list",
  "text + text",
  "formula list",
] as const;

export type ValueLimits = ReturnType<typeof valueLimits>;

export function valueLimits(maxElements: number, maxBytes: number) {
  function checkSize(elements: number, units = 0) {
    if (elements > maxElements || units * 2 > maxBytes)
      throw ItemQueryMemoryLimit.make({});
  }

  // Count each occurrence, even when a formula returns the same child twice.
  function countList(length: number) {
    checkSize(length);
    let elements = length;
    let units = 0;
    const include = (value: FilterValue, depth = 1): void => {
      if (typeof value === "string") {
        units += value.length;
        checkSize(0, units);
      } else if (isError(value)) {
        const { fault } = value;
        if (fault.code === "unparseable-text")
          units += 2 + 6 * fault.text.length;
        else if ("found" in fault && typeof fault.found === "string")
          units += fault.found.length;
        checkSize(0, units);
      } else if (Array.isArray(value)) {
        if (depth >= 128) throw ItemQueryMemoryLimit.make({});
        elements += value.length;
        checkSize(elements);
        const children: readonly FilterValue[] = value;
        for (const child of children) include(child, depth + 1);
      }
    };
    return include;
  }

  function checkFold(text: string) {
    if (/^\p{ASCII}*$/u.test(text)) return checkSize(0, text.length);
    // Measure NFKD in small chunks without splitting a surrogate pair.
    const chunkSize = 64;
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
        width = Math.max(
          chunk.normalize("NFKD").length,
          searchFold(chunk).length,
        );
        previous = chunk;
      }
      units += width;
      start = end;
    }
    checkSize(0, units + Math.ceil(units / 30));
  }

  return { checkSize, countList, checkFold } as const;
}

export const VALUE_LIMITS = valueLimits(65_536, 4 * 1024 ** 2);
