import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import manifest from "@zotlit/pandoc-pack/package.json" with { type: "json" };
import pandocPackage from "@zotlit/pandoc/package.json" with { type: "json" };
import provenance from "@zotlit/pandoc/provenance.json" with { type: "json" };
import { PACK_INDEX_BYTES, parseIndex } from "@zotlit/resource-pack/format.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { bytesRange, readPackEntries } from "@zotlit/resource-pack/reader.ts";
import { writeContainer } from "@zotlit/scripts/shell/pack-build";

import { pandocPackContents } from "./pack.ts";
import { exportWorkerScript } from "./worker.ts";

const PANDOC_VERSION = manifest.packEntries["pandoc-engine"].version;
const PANDOC_BINARY = new TextEncoder().encode("\0asm pretend pandoc");
const WORKER_SCRIPT = "servePandoc(self);\n";
const PANDOC_COPYRIGHT = "Pandoc\nCopyright (C) 2006-2024 John MacFarlane\n";
const PANDOC_COPYING = "# GNU GENERAL PUBLIC LICENSE\n";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const PINS = {
  "pandoc-engine": { version: PANDOC_VERSION, sha256: sha256(PANDOC_BINARY) },
  "pandoc-export-worker": {
    version: "1.0.0",
    sha256: sha256(new TextEncoder().encode(WORKER_SCRIPT)),
  },
};

async function pandocFolder() {
  const folder = await mkdtemp(join(tmpdir(), "zotlit-pandoc-"));
  await writeFile(join(folder, "package.json"), JSON.stringify(pandocPackage));
  await writeFile(join(folder, "provenance.json"), JSON.stringify(provenance));
  await writeFile(
    join(folder, "NOTICE.md"),
    "https://github.com/aidenlx/pandoc-zotlit/tree/example",
  );
  await writeFile(
    join(folder, "THIRD-PARTY-LICENSES.txt"),
    "/* Haskell licences */",
  );
  await mkdir(join(folder, "licenses"));
  await writeFile(
    join(folder, "licenses", "COPYING"),
    "Linked library licence",
  );
  await writeFile(join(folder, "COPYRIGHT"), PANDOC_COPYRIGHT);
  await writeFile(join(folder, "COPYING.md"), PANDOC_COPYING);
  await writeFile(join(folder, "pandoc.wasm"), PANDOC_BINARY);
  return {
    folder,
    [Symbol.asyncDispose]: () => rm(folder, { recursive: true, force: true }),
  };
}

const buildPandocPack = async (pins: PackPins, releaseDir: string) =>
  writeContainer(
    await pandocPackContents(pins, { releaseDir, workerScript: WORKER_SCRIPT }),
  );

describe("the Pandoc Pack", () => {
  it("pins the export worker that its source builds", async () => {
    const script = new TextEncoder().encode(await exportWorkerScript());

    expect(parsePackPins(manifest)["pandoc-export-worker"]?.sha256).toBe(
      sha256(script),
    );
  });

  it("packs the export worker and the Pandoc Engine of the release, with the GPL text and the source of its version", async () => {
    await using pandoc = await pandocFolder();
    const pack = await buildPandocPack(PINS, pandoc.folder);

    const read = await readPackEntries(
      bytesRange(pack),
      Object.entries(PINS).map(([name, pin]) => ({ name, ...pin })),
    );
    expect(
      read.ok &&
        Object.keys(PINS).map((name) =>
          new TextDecoder().decode(read.entries.get(name)),
        ),
    ).toEqual([new TextDecoder().decode(PANDOC_BINARY), WORKER_SCRIPT]);
    const index = parseIndex(pack.subarray(0, PACK_INDEX_BYTES));
    const engine = index?.entries.find(({ name }) => name === "pandoc-engine");
    expect(engine?.upstreamVersion).toBe(pandocPackage.version);
    const text = new TextDecoder().decode(pack);
    expect(text).toContain(`Pandoc ${provenance.tag}, GPL-2.0-or-later.`);
    expect(text).toContain("Copyright (C) 2006-2024 John MacFarlane");
    expect(text).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(text).toContain(
      "https://github.com/aidenlx/pandoc-zotlit/tree/example",
    );
    expect(text).toContain("/* Haskell licences * /");
    expect(text).toContain("Linked library licence");
  });

  it("refuses Pandoc bytes that differ from the pin", async () => {
    await using pandoc = await pandocFolder();
    await expect(
      buildPandocPack(
        {
          ...PINS,
          "pandoc-engine": { version: PANDOC_VERSION, sha256: "0".repeat(64) },
        },
        pandoc.folder,
      ),
    ).rejects.toThrow(
      `The bytes of "pandoc-engine" hash to ${sha256(PANDOC_BINARY)}, and its pin is ${"0".repeat(64)}`,
    );
  });
});
