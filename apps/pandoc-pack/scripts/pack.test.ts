import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import manifest from "@zotlit/pandoc-pack/package.json" with { type: "json" };
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { writeContainer } from "@zotlit/scripts/shell/pack-build";

import { pandocPackContents } from "./pack.ts";

const PANDOC_VERSION = "3.15";
const PANDOC_BINARY = new TextEncoder().encode("\0asm pretend pandoc");
const PANDOC_COPYRIGHT = "Pandoc\nCopyright (C) 2006-2024 John MacFarlane\n";
const PANDOC_COPYING = "# GNU GENERAL PUBLIC LICENSE\n";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const PINS = {
  "pandoc-engine": { version: PANDOC_VERSION, sha256: sha256(PANDOC_BINARY) },
};

async function pandocFolder() {
  const folder = await mkdtemp(join(tmpdir(), "zotlit-pandoc-"));
  await writeFile(join(folder, "COPYRIGHT"), PANDOC_COPYRIGHT);
  await writeFile(join(folder, "COPYING.md"), PANDOC_COPYING);
  await writeFile(join(folder, "pandoc.wasm"), PANDOC_BINARY);
  return {
    folder,
    [Symbol.asyncDispose]: () => rm(folder, { recursive: true, force: true }),
  };
}

const buildPandocPack = async (pins: PackPins, release: string) =>
  writeContainer(await pandocPackContents(pins, release));

describe("the Pandoc Pack", () => {
  it("pins only the Pandoc Engine in its package.json", () => {
    expect(Object.keys(parsePackPins(manifest))).toEqual(["pandoc-engine"]);
  });

  it("packs the Pandoc Engine of the release, with the GPL text and the source of its version", async () => {
    await using pandoc = await pandocFolder();
    const pack = await buildPandocPack(PINS, pandoc.folder);

    const read = await readPackEntry(bytesRange(pack), {
      name: "pandoc-engine",
      ...PINS["pandoc-engine"],
    });
    expect(read.ok && Array.from(read.bytes)).toEqual(
      Array.from(PANDOC_BINARY),
    );
    const text = new TextDecoder().decode(pack);
    expect(text).toContain("Copyright (C) 2006-2024 John MacFarlane");
    expect(text).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(text).toContain("https://github.com/jgm/pandoc/tree/3.15");
  });

  it("refuses Pandoc bytes that differ from the pin", async () => {
    await using pandoc = await pandocFolder();
    await expect(
      buildPandocPack(
        {
          "pandoc-engine": { version: PANDOC_VERSION, sha256: "0".repeat(64) },
        },
        pandoc.folder,
      ),
    ).rejects.toThrow(
      `The bytes of "pandoc-engine" hash to ${sha256(PANDOC_BINARY)}, and its pin is ${"0".repeat(64)}`,
    );
  });
});
