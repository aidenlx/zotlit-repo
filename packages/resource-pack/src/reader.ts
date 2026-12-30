import type { PackFailure, PackIndexEntry } from "#format.ts";
import type { AcceptedEntry } from "#pins.ts";

import { PACK_COMPAT, PACK_INDEX_BYTES, parseIndex } from "#format.ts";
import { sha256Hex } from "#sha256.ts";

/** Reads one range of the pack file into a buffer that the caller then owns. It rejects with an error whose `reason` is `missing` when the file is not there. */
export type ReadRange = (
  offset: number,
  length: number,
) => Promise<Uint8Array<ArrayBuffer>>;

export type PackRead =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly failure: PackFailure };

export function bytesRange(pack: Uint8Array): ReadRange {
  return async (offset, length) => pack.slice(offset, offset + length);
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

const BASE64_PART = 0x40000;

export function entryContent(
  text: Uint8Array,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const decoder = new TextDecoder();
  let at = 0;
  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      pull(controller) {
        if (at >= text.length) return controller.close();
        const part = text.subarray(at, (at += BASE64_PART));
        controller.enqueue(Uint8Array.fromBase64(decoder.decode(part)));
      },
    },
    { highWaterMark: 0 },
  ).pipeThrough(new DecompressionStream("gzip"));
}

export async function entryBytes(
  text: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(entryContent(text)).arrayBuffer());
}

const VERSION = /^(?:0|[1-9]\d*)(?:[.-](?:[a-z]+|0|[1-9]\d*))*$/;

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
          : left.localeCompare(right, "en");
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
): PackFailure {
  const version = entry.upstreamVersion;
  if (version === accepted.version || !VERSION.test(version)) {
    return {
      kind: "entry-damaged",
      name: entry.name,
      detail: `The entry holds ${entry.sha256}, and ZotLit accepts ${accepted.sha256}`,
    };
  }
  const older = compareVersions(version, accepted.version) < 0;
  return {
    kind: older ? "entry-older" : "entry-newer",
    name: entry.name,
    version,
    accepted: accepted.version,
  };
}

export type PackTexts =
  | {
      readonly ok: true;
      /** Each text is a view of the one buffer of the read. */
      readonly texts: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    }
  | { readonly ok: false; readonly failure: PackFailure };

/** Reads the index and then, in one more read, the packed text of every accepted entry. */
export async function readPackTexts(
  read: ReadRange,
  accepted: readonly AcceptedEntry[],
): Promise<PackTexts> {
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
  const entries: PackIndexEntry[] = [];
  for (const pin of accepted) {
    const { name, sha256 } = pin;
    const found = index.entries.find((candidate) => candidate.name === name);
    if (!found) return refused({ kind: "entry-missing", name });
    if (found.sha256 !== sha256) return refused(unaccepted(found, pin));
    entries.push(found);
  }
  const start = Math.min(...entries.map(({ offset }) => offset));
  const end = Math.max(...entries.map(({ offset, length }) => offset + length));
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await read(start, end - start);
  } catch (error) {
    return refused({ kind: "pack-unreadable", detail: detailOf(error) });
  }
  const texts = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const { name, offset, length, textSha256 } of entries) {
    const text = bytes.subarray(offset - start, offset - start + length);
    const actual = await sha256Hex(text);
    if (actual !== textSha256) {
      return refused({
        kind: "entry-damaged",
        name,
        detail: `The packed text hashes to ${actual}, and the index states ${textSha256}`,
      });
    }
    texts.set(name, text);
  }
  return { ok: true, texts };
}

export type PackReads =
  | {
      readonly ok: true;
      readonly entries: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
    }
  | { readonly ok: false; readonly failure: PackFailure };

export async function readPackEntries(
  read: ReadRange,
  accepted: readonly AcceptedEntry[],
): Promise<PackReads> {
  const result = await readPackTexts(read, accepted);
  if (!result.ok) return result;
  const entries = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [name, text] of result.texts)
    entries.set(name, await entryBytes(text));
  return { ok: true, entries };
}

export async function readPackEntry(
  read: ReadRange,
  accepted: AcceptedEntry,
): Promise<PackRead> {
  const result = await readPackEntries(read, [accepted]);
  return result.ok
    ? { ok: true, bytes: result.entries.get(accepted.name)! }
    : result;
}
