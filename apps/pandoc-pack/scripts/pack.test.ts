import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import manifest from "@zotlit/pandoc-pack/package.json" with { type: "json" };
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { bytesRange, readPackEntry } from "@zotlit/resource-pack/reader.ts";
import { writeContainer } from "@zotlit/scripts/shell/pack-build";

import { pandocPackContents } from "./pack.ts";

const PANDOC_VERSION = "3.10";
const PANDOC_BINARY = new TextEncoder().encode("\0asm pretend pandoc");
const PANDOC_LICENSE =
  "Pandoc is released under the [GPL], version 2 or later:\n\nCopyright (C) 2006-2024 John MacFarlane\n";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const PINS = {
  "pandoc-engine": { version: PANDOC_VERSION, sha256: sha256(PANDOC_BINARY) },
};

async function installedPandoc(version = PANDOC_VERSION) {
  const packageDir = await mkdtemp(join(tmpdir(), "zotlit-pandoc-wasm-"));
  await mkdir(join(packageDir, "src"), { recursive: true });
  await writeFile(join(packageDir, "pandoc-version.txt"), `${version}\n`);
  await writeFile(join(packageDir, "LICENSE"), PANDOC_LICENSE);
  await writeFile(join(packageDir, "src", "pandoc.wasm"), PANDOC_BINARY);
  return {
    packageDir,
    [Symbol.asyncDispose]: () =>
      rm(packageDir, { recursive: true, force: true }),
  };
}

const buildPandocPack = async (pins: PackPins, pandocWasm: string) =>
  writeContainer(await pandocPackContents(pins, pandocWasm));

describe("the Pandoc Pack", () => {
  it("pins only the Pandoc Engine in its package.json", () => {
    expect(Object.keys(parsePackPins(manifest))).toEqual(["pandoc-engine"]);
  });

  it("packs the Pandoc Engine of the installed package, with the GPL text and the source of its version", async () => {
    await using pandoc = await installedPandoc();
    const pack = await buildPandocPack(PINS, pandoc.packageDir);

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
    expect(text).toContain("Version 2, June 1991");
    expect(text).toContain("https://github.com/jgm/pandoc/tree/3.10");
  });

  it("refuses a Pandoc that links a Haskell package with no licence notice", async () => {
    await using pandoc = await installedPandoc();
    await writeFile(
      join(pandoc.packageDir, "src", "pandoc.wasm"),
      "\0aeson-2.2.5.0-1f0c\0Data.Aeson\0aeson-9.9-1f0c\0",
    );
    await expect(buildPandocPack(PINS, pandoc.packageDir)).rejects.toThrow(
      "links Haskell packages with no licence notice: aeson-9.9. Add",
    );
  });

  it("refuses Pandoc bytes that differ from the pin", async () => {
    await using pandoc = await installedPandoc();
    await expect(
      buildPandocPack(
        {
          "pandoc-engine": { version: PANDOC_VERSION, sha256: "0".repeat(64) },
        },
        pandoc.packageDir,
      ),
    ).rejects.toThrow(
      `The bytes of "pandoc-engine" hash to ${sha256(PANDOC_BINARY)}, and its pin is ${"0".repeat(64)}`,
    );
  });

  it("refuses an installed Pandoc of another version than the pin", async () => {
    await using pandoc = await installedPandoc("3.11");
    await expect(buildPandocPack(PINS, pandoc.packageDir)).rejects.toThrow(
      'The installed pandoc-wasm holds Pandoc 3.11, and the pin of "pandoc-engine" is 3.10',
    );
  });
});
