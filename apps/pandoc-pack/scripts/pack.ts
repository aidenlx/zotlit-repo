import { readFile } from "node:fs/promises";
import { join } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackContents } from "@zotlit/scripts/shell/pack-build";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

export async function pandocPackContents(
  pins: PackPins,
  release: string,
): Promise<PackContents> {
  const name = "pandoc-engine";
  const { version, sha256 } = pinOf(pins, name);
  const copyright = await readFile(join(release, "COPYRIGHT"), "utf8");
  const copying = await readFile(join(release, "COPYING.md"), "utf8");
  return {
    notice: [
      "The Pandoc Pack redistributes the binary below under its own licence.",
      `${name}: Pandoc ${version}, GPL-2.0-or-later. Source code: https://github.com/jgm/pandoc/tree/${version}`,
      copyright.trim(),
      copying.trim(),
    ].join("\n\n"),
    entries: [
      {
        name,
        bytes: new Uint8Array(await readFile(join(release, "pandoc.wasm"))),
        sha256,
        upstreamVersion: version,
      },
    ],
  };
}
