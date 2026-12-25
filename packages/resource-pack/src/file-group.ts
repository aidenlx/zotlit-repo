const HEADER_LENGTH = 4;

/** One entry that holds many named files: a 4-byte big-endian header length, a JSON header of `[name, length]` pairs, then the files in that order. */
export function encodeFileGroup(
  files: ReadonlyMap<string, Uint8Array>,
): Uint8Array<ArrayBuffer> {
  const header = new TextEncoder().encode(
    JSON.stringify([...files].map(([name, bytes]) => [name, bytes.length])),
  );
  let size = HEADER_LENGTH + header.length;
  for (const bytes of files.values()) size += bytes.length;
  const group = new Uint8Array(size);
  new DataView(group.buffer).setUint32(0, header.length);
  group.set(header, HEADER_LENGTH);
  let at = HEADER_LENGTH + header.length;
  for (const bytes of files.values()) {
    group.set(bytes, at);
    at += bytes.length;
  }
  return group;
}

function isHeader(value: unknown): value is readonly [string, number][] {
  return (
    Array.isArray(value) &&
    value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        Number.isSafeInteger(pair[1]) &&
        pair[1] >= 0,
    )
  );
}

/** Each file is a copy with a buffer of its own, so that a postMessage of one file does not clone the group. */
export function decodeFileGroup(
  group: Uint8Array,
): ReadonlyMap<string, Uint8Array<ArrayBuffer>> {
  if (group.length < HEADER_LENGTH)
    throw new Error("The file group has no header length");
  const length = new DataView(
    group.buffer,
    group.byteOffset,
    group.byteLength,
  ).getUint32(0);
  const header: unknown = JSON.parse(
    new TextDecoder().decode(
      group.subarray(HEADER_LENGTH, HEADER_LENGTH + length),
    ),
  );
  if (!isHeader(header)) throw new Error("The file group has no file list");
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let at = HEADER_LENGTH + length;
  for (const [name, size] of header) {
    if (at + size > group.length)
      throw new Error(`The file group ends inside ${name}`);
    files.set(name, group.slice(at, at + size));
    at += size;
  }
  if (at !== group.length)
    throw new Error("The file group has bytes after its last file");
  return files;
}
