#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";

const [path] = process.argv.slice(2);
if (path === undefined) {
  console.error("Usage: node scripts/strip-wasm.ts <module.wasm>");
  process.exit(2);
}
const bytes = readFileSync(path);
const header = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
if (!bytes.subarray(0, 8).equals(header))
  throw new Error(`${path} is not a WebAssembly module`);
const kept: Buffer[] = [header];
let offset = 8;
while (offset < bytes.length) {
  const start = offset;
  const kind = bytes[offset++];
  let length = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = bytes[offset++] ?? 0;
    length += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) break;
  }
  offset += length;
  if (kind !== 0) kept.push(bytes.subarray(start, offset));
}
writeFileSync(path, Buffer.concat(kept));
