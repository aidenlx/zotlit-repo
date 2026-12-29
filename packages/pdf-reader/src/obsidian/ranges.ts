import { localServerTurn } from "@zotlit/resource-pack/local-range.ts";
import type { ReadInTurn } from "@zotlit/resource-pack/local-range.ts";

const PROBE_BYTES = 2048;

interface Range {
  readonly offset: number;
  readonly length: number;
  readonly size?: number;
}

interface RangeRead {
  readonly status: number;
  readonly total: number | null;
  readonly bytes: Uint8Array | null;
}

function readIn(
  read: ReadInTurn,
  { offset, length, size }: Range,
): Promise<RangeRead> {
  return read(
    { offset, length, cache: "no-store" },
    async ({ status, total, readUpTo }) => {
      if (total === null || (size !== undefined && total !== size)) {
        return { status, total, bytes: null };
      }
      const bytes = await readUpTo(length);
      return { status, total, bytes: bytes.length === length ? bytes : null };
    },
  );
}

export function readRange(
  url: string,
  { signal, ...range }: Range & { readonly signal?: AbortSignal },
): Promise<RangeRead> {
  return localServerTurn(url, (read) => readIn(read, range), { signal });
}

/**
 * Whether the server of `url` gives one range of the file. It reads two
 * overlapping ranges, which must agree, so a server that answers 206 but sends
 * the file from its first byte gives none. A server that ignores `Range`
 * answers 200, as Obsidian on iOS does for a PDF; the check cancels that body,
 * so it reads no more of the file. The file must hold at least 2 KiB.
 */
export function servesRanges(url: string): Promise<boolean> {
  return localServerTurn(url, async (read) => {
    const head = await readIn(read, { offset: 0, length: PROBE_BYTES });
    if (!head.bytes || head.total === null) return false;
    const { bytes, total } = head;
    const half = PROBE_BYTES / 2;
    const tail = await readIn(read, {
      offset: half,
      length: half,
      size: total,
    });
    return (
      tail.bytes?.every((byte, index) => byte === bytes[half + index]) ?? false
    );
  });
}
