#!/usr/bin/env node
import { unzipSync } from "fflate";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import manifest from "@zotlit/pandoc-pack/package.json" with { type: "json" };

const { version } = manifest.packEntries["pandoc-engine"];

const ARCHIVE_URL = `https://github.com/jgm/pandoc/releases/download/${version}/pandoc-${version}-wasm.zip`;
const ARCHIVE_SHA256 =
  "0a8b2878dd7eb446387f52fc3b2fc5a51c2ce507c745a49900e597c13958b27c";

const RELEASE_DIR = resolve(
  import.meta.dirname,
  "../node_modules/.cache/pandoc",
  ARCHIVE_SHA256,
);

/** Gives the folder of the official Pandoc release for WebAssembly: `pandoc.wasm`, `COPYRIGHT` and `COPYING.md`. The first call downloads it. */
export async function pandocRelease(): Promise<string> {
  if (existsSync(RELEASE_DIR)) return RELEASE_DIR;
  const response = await fetch(ARCHIVE_URL);
  if (!response.ok)
    throw new Error(`${ARCHIVE_URL} answers HTTP ${response.status}`);
  const archive = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(archive).digest("hex");
  if (sha256 !== ARCHIVE_SHA256)
    throw new Error(
      `${ARCHIVE_URL} hashes to ${sha256}, and its pin is ${ARCHIVE_SHA256}`,
    );
  const partial = `${RELEASE_DIR}.${randomUUID()}`;
  await mkdir(partial, { recursive: true });
  for (const [path, bytes] of Object.entries(unzipSync(archive)))
    if (!path.endsWith("/"))
      await writeFile(join(partial, basename(path)), bytes);
  try {
    await rename(partial, RELEASE_DIR);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    if (!existsSync(RELEASE_DIR)) throw error;
  }
  return RELEASE_DIR;
}

if (import.meta.main) console.log(await pandocRelease());
