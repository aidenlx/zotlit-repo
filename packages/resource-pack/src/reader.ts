import type { PackFailure, PackIndexEntry } from "#format.ts";
import type { AcceptedEntry } from "#pins.ts";

import { PACK_COMPAT, PACK_INDEX_BYTES, parseIndex } from "#format.ts";
import { sha256Hex } from "#sha256.ts";

/** Reads one range of the pack file. It rejects with an error whose `reason` is `missing` when the file is not there. */
export type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

export type PackRead =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array<ArrayBuffer>;
      readonly sha256: string;
    }
  | { readonly ok: false; readonly failure: PackFailure };

export function bytesRange(pack: Uint8Array): ReadRange {
  return async (offset, length) => pack.subarray(offset, offset + length);
}

const refused = (
  failure: PackFailure,
): { readonly ok: false; readonly failure: PackFailure } => ({
  ok: false,
  failure,
});

const isMissing = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "reason" in error &&
  error.reason === "missing";

const detailOf = (error: unknown): string =>
  error instanceof Error ? error.message || error.name : String(error);

async function decodeEntry(text: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(
    `data:application/octet-stream;base64,${new TextDecoder().decode(text)}`,
  );
  if (!response.body) throw new Error("The entry decoded to no body");
  const raw = response.body.pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(raw).arrayBuffer());
}

const VERSION = /^(?:0|[1-9]\d*)(?:[.-](?:[a-z]+|[a-z]*(?:0|[1-9]\d*)))*$/;

const NUMBER = /^\d+$/;

function compareParts(a: readonly string[], b: readonly string[]): number {
  for (let at = 0; at < Math.min(a.length, b.length); at++) {
    const [left, right] = [a[at]!, b[at]!];
    const order =
      NUMBER.test(left) && NUMBER.test(right)
        ? Number(left) - Number(right)
        : NUMBER.test(left) !== NUMBER.test(right)
          ? NUMBER.test(left)
            ? -1
            : 1
          : left.localeCompare(right, "en", { numeric: true });
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function compareVersions(a: string, b: string): number {
  const [releaseA = "", ...preA] = a.split("-");
  const [releaseB = "", ...preB] = b.split("-");
  const release = compareParts(releaseA.split("."), releaseB.split("."));
  if (release !== 0) return release;
  if (preA.length === 0 || preB.length === 0) return preB.length - preA.length;
  return compareParts(
    preA.join("-").split(/[.-]/u),
    preB.join("-").split(/[.-]/u),
  );
}

function unaccepted(
  entry: PackIndexEntry,
  accepted: AcceptedEntry,
  detail: string,
): PackFailure {
  const version = entry.upstreamVersion;
  if (
    version === accepted.version ||
    (version !== undefined && !VERSION.test(version))
  ) {
    return { kind: "entry-damaged", name: entry.name, detail };
  }
  const older =
    version === undefined || compareVersions(version, accepted.version) < 0;
  return {
    kind: older ? "entry-older" : "entry-newer",
    name: entry.name,
    version,
    accepted: accepted.version,
  };
}

export type PackReads =
  | {
      readonly ok: true;
      readonly entries: ReadonlyMap<
        string,
        { readonly bytes: Uint8Array<ArrayBuffer>; readonly sha256: string }
      >;
    }
  | { readonly ok: false; readonly failure: PackFailure };

/** The text of accepted entries, as the pack file holds it. A host can send it to a Worker to decode. */
export interface PackText {
  readonly entries: readonly {
    readonly accepted: AcceptedEntry;
    readonly found: PackIndexEntry;
  }[];
  /** The bytes of the pack file from `start`, which hold every entry. */
  readonly bytes: Uint8Array;
  readonly start: number;
}

export type PackTextRead =
  | { readonly ok: true; readonly text: PackText }
  | { readonly ok: false; readonly failure: PackFailure };

/** Reads the index and then, in one more read, every accepted entry. */
export async function readPackText(
  read: ReadRange,
  accepted: readonly AcceptedEntry[],
): Promise<PackTextRead> {
  let head: Uint8Array;
  try {
    head = await read(0, PACK_INDEX_BYTES);
  } catch (error) {
    return refused(
      isMissing(error)
        ? { kind: "pack-absent" }
        : { kind: "pack-unreadable", detail: detailOf(error) },
    );
  }
  const index = parseIndex(head);
  if (!index) {
    return refused({
      kind: "pack-unreadable",
      detail: "The file does not start with a pack index",
    });
  }
  if (index.compat !== PACK_COMPAT) {
    return refused({
      kind: index.compat < PACK_COMPAT ? "pack-outdated" : "plugin-outdated",
      pack: index.compat,
      reader: PACK_COMPAT,
    });
  }
  const entries: PackText["entries"][number][] = [];
  for (const pin of accepted) {
    const { name } = pin;
    const found = index.entries.find((candidate) => candidate.name === name);
    if (!found) return refused({ kind: "entry-missing", name });
    entries.push({ accepted: pin, found });
  }
  const start = Math.min(...entries.map(({ found }) => found.offset));
  const end = Math.max(
    ...entries.map(({ found }) => found.offset + found.length),
  );
  try {
    const bytes = await read(start, end - start);
    return { ok: true, text: { entries, bytes, start } };
  } catch (error) {
    return refused({ kind: "pack-unreadable", detail: detailOf(error) });
  }
}

export async function decodePackText(text: PackText): Promise<PackReads> {
  const entries = new Map<
    string,
    { readonly bytes: Uint8Array<ArrayBuffer>; readonly sha256: string }
  >();
  for (const { accepted: pin, found: entry } of text.entries) {
    const at = entry.offset - text.start;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await decodeEntry(text.bytes.subarray(at, at + entry.length));
    } catch (error) {
      return refused(unaccepted(entry, pin, detailOf(error)));
    }
    const actual = await sha256Hex(bytes);
    if (actual !== pin.sha256) {
      return refused(
        unaccepted(
          entry,
          pin,
          `The entry hashes to ${actual}, and ZotLit accepts ${pin.sha256}`,
        ),
      );
    }
    entries.set(pin.name, { bytes, sha256: actual });
  }
  return { ok: true, entries };
}

export async function readPackEntries(
  read: ReadRange,
  accepted: readonly AcceptedEntry[],
): Promise<PackReads> {
  const result = await readPackText(read, accepted);
  return result.ok ? decodePackText(result.text) : result;
}

export async function readPackEntry(
  read: ReadRange,
  accepted: AcceptedEntry,
): Promise<PackRead> {
  const result = await readPackEntries(read, [accepted]);
  if (!result.ok) return result;
  const { bytes, sha256 } = result.entries.get(accepted.name)!;
  return { ok: true, bytes, sha256 };
}
