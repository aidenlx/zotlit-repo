import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import { pandocLicences, pinOf } from "@zotlit/scripts/shell/pack-build";

export interface PandocPackSources {
  readonly releaseDir: string;
  readonly workerScript: string;
}

export async function pandocPackContents(
  pins: PackPins,
  { releaseDir, workerScript }: PandocPackSources,
): Promise<PackContents> {
  const name = "pandoc-engine";
  const { version, sha256 } = pinOf(pins, name);
  const workerName = "pandoc-export-worker";
  const worker = pinOf(pins, workerName);
  const { version: installed } = JSON.parse(
    await readFile(join(releaseDir, "package.json"), "utf8"),
  ) as { readonly version: string };
  if (installed !== version)
    throw new Error(
      `The installed @zotlit/pandoc is ${installed}, and the pin of "${name}" is ${version}`,
    );
  const { tag } = JSON.parse(
    await readFile(join(releaseDir, "provenance.json"), "utf8"),
  ) as { readonly tag: string };
  return {
    notice: [
      "The Pandoc Pack redistributes the binary below under its own licence.",
      `${name}: Pandoc ${tag}, GPL-2.0-or-later.`,
      await pandocLicences(releaseDir),
      `${workerName}: adapted from pandoc-wasm 1.1.0 (https://github.com/pandoc/pandoc-wasm), © Tweag I/O Limited, Johannes Wilm, and pandoc-wasm contributors, MIT License. The script holds the notices of the packages in it.`,
    ].join("\n\n"),
    entries: [
      {
        name,
        bytes: new Uint8Array(await readFile(join(releaseDir, "pandoc.wasm"))),
        sha256,
        upstreamVersion: version,
      },
      {
        name: workerName,
        bytes: new TextEncoder().encode(workerScript),
        sha256: worker.sha256,
        upstreamVersion: worker.version,
      },
    ],
  };
}
