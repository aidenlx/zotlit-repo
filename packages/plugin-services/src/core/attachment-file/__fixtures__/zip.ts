import { deflateRawSync } from "node:zlib";

/** How a test ZIP is made: each field may be set to a value the plugin must refuse. */
export interface ZipEntryInput {
  readonly name?: Uint8Array | string;
  readonly bytes: Uint8Array;
  /** 0 STORE, 8 DEFLATE, or a method the plugin refuses. */
  readonly method?: number;
  readonly flags?: number;
  /** The data as written, the file deflated by default for method 8. */
  readonly data?: Uint8Array;
  readonly centralSizes?: { readonly compressed?: number; readonly size?: number };
  readonly localSizes?: { readonly compressed?: number; readonly size?: number };
  readonly localHeaderOffset?: number;
  readonly localMethod?: number;
  readonly localFlags?: number;
  readonly localExtra?: number;
}

export interface ZipOptions {
  readonly comment?: number;
  readonly zip64Locator?: boolean;
  readonly endEntries?: number;
  readonly directoryOffset?: number;
}

const u16 = (value: number) => {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
};
const u32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
};
const join = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** A ZIP as Zotero writes it to a WebDAV server, entry by entry. */
export function zipOf(
  entries: readonly ZipEntryInput[],
  options: ZipOptions = {},
): Uint8Array<ArrayBuffer> {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 0;
    const data =
      entry.data ?? (method === 8 ? deflateRawSync(entry.bytes) : entry.bytes);
    const name =
      typeof entry.name === "string" || entry.name === undefined
        ? new TextEncoder().encode(entry.name ?? "file.pdf")
        : entry.name;
    const flags = entry.flags ?? 0;
    const descriptor = (flags & 0x8) !== 0;
    const compressed = entry.centralSizes?.compressed ?? data.length;
    const size = entry.centralSizes?.size ?? entry.bytes.length;
    const extra = new Uint8Array(entry.localExtra ?? 0);
    const local = join([
      u32(0x04034b50),
      u16(20),
      u16(entry.localFlags ?? flags),
      u16(entry.localMethod ?? method),
      u16(0),
      u16(0),
      u32(0),
      u32(entry.localSizes?.compressed ?? (descriptor ? 0 : compressed)),
      u32(entry.localSizes?.size ?? (descriptor ? 0 : size)),
      u16(name.length),
      u16(extra.length),
      name,
      extra,
      data,
      descriptor
        ? join([u32(0x08074b50), u32(0), u32(compressed), u32(size)])
        : new Uint8Array(0),
    ]);
    centrals.push(
      join([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(flags),
        u16(method),
        u16(0),
        u16(0),
        u32(0),
        u32(compressed),
        u32(size),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(entry.localHeaderOffset ?? offset),
        name,
      ]),
    );
    locals.push(local);
    offset += local.length;
  }
  const directory = join(centrals);
  const comment = new Uint8Array(options.comment ?? 0);
  return join([
    ...locals,
    directory,
    options.zip64Locator
      ? join([u32(0x07064b50), u32(0), u32(0), u32(0), u32(1)])
      : new Uint8Array(0),
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(options.endEntries ?? entries.length),
    u16(options.endEntries ?? entries.length),
    u32(directory.length),
    u32(options.directoryOffset ?? offset),
    u16(comment.length),
    comment,
  ]);
}
