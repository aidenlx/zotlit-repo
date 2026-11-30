import type { PackFailure, PackIndexEntry } from "#format.ts";
import type { AcceptedEntry } from "#pins.ts";

import { PACK_COMPAT, PACK_INDEX_BYTES, parseIndex } from "#format.ts";
import { sha256Hex } from "#sha256.ts";

export type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

export interface PackEntryLocation {
  readonly url: string;
  readonly entry: AcceptedEntry;
  readonly version: string;
}

export class PackAbsentError extends Error {
  override readonly name = "PackAbsentError";
}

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

const refused = (failure: PackFailure): PackRead => ({ ok: false, failure });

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
    version === undefined ||
    version.localeCompare(accepted.version, "en", { numeric: true }) < 0;
  return {
    kind: older ? "entry-older" : "entry-newer",
    name: entry.name,
    version,
    accepted: accepted.version,
  };
}

export async function readPackEntry(
  read: ReadRange,
  accepted: AcceptedEntry,
): Promise<PackRead> {
  let head: Uint8Array;
  try {
    head = await read(0, PACK_INDEX_BYTES);
  } catch (error) {
    return refused(
      error instanceof PackAbsentError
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
  const { name } = accepted;
  const entry = index.entries.find((candidate) => candidate.name === name);
  if (!entry) return refused({ kind: "entry-missing", name });

  let text: Uint8Array;
  try {
    text = await read(entry.offset, entry.length);
  } catch (error) {
    return refused({ kind: "pack-unreadable", detail: detailOf(error) });
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await decodeEntry(text);
  } catch (error) {
    return refused(unaccepted(entry, accepted, detailOf(error)));
  }
  const actual = await sha256Hex(bytes);
  if (actual !== accepted.sha256) {
    return refused(
      unaccepted(
        entry,
        accepted,
        `The entry hashes to ${actual}, and ZotLit accepts ${accepted.sha256}`,
      ),
    );
  }
  return { ok: true, bytes, sha256: actual };
}
