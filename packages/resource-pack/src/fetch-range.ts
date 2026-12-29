import type { RangeFetch } from "#local-range.ts";
import type { ReadRange } from "#reader.ts";

import { localServerTurn } from "#local-range.ts";
import { PackAbsentError } from "#reader.ts";

export interface FetchRangeOptions {
  readonly fetch?: RangeFetch;
}

export function fetchRange(
  url: string,
  { fetch }: FetchRangeOptions = {},
): ReadRange {
  return (offset, length) =>
    localServerTurn(
      url,
      (read) =>
        read({ offset, length }, async ({ status, total, readUpTo }) => {
          if (status === 404) {
            throw new PackAbsentError(`No pack file at ${url}`);
          }
          if (status === 206) {
            if (total === null) {
              throw new Error("The pack file answered with another range");
            }
            return readUpTo(length);
          }
          if (status !== 200) {
            throw new Error(`The pack file answered ${status}`);
          }
          const bytes = await readUpTo(offset + length);
          return bytes.length <= length ? bytes : bytes.subarray(offset);
        }),
      { fetch },
    );
}
