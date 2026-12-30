import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import { pinOf } from "@zotlit/scripts/shell/pack-build";

const CITEPROC = "citeproc";

const LICENCES = [
  "NOTICE.md",
  "COPYING.md",
  "COPYRIGHT",
  "THIRD-PARTY-LICENSES.txt",
];

const LINKED_LICENCES = "licenses";

export async function citeprocEntry(
  pins: PackPins,
  packageDir: string,
): Promise<{ readonly source: PackSource; readonly notice: string }> {
  const read = (file: string) => readFile(join(packageDir, file), "utf8");
  const { tag } = JSON.parse(await read("provenance.json")) as {
    readonly tag: string;
  };
  const pin = pinOf(pins, CITEPROC);
  if (tag !== pin.version)
    throw new Error(
      `The installed @zotlit/citeproc is ${tag}, and the pin of "${CITEPROC}" is ${pin.version}`,
    );
  const linked = await readdir(join(packageDir, LINKED_LICENCES), {
    recursive: true,
    withFileTypes: true,
  });
  const linkedFiles = linked
    .filter((entry) => entry.isFile())
    .map((entry) => relative(packageDir, join(entry.parentPath, entry.name)))
    .sort();
  const licences = await Promise.all([
    ...LICENCES.map(read),
    ...linkedFiles.map(async (file) => `${file}:\n\n${await read(file)}`),
  ]);
  return {
    source: {
      name: CITEPROC,
      bytes: new Uint8Array(await readFile(join(packageDir, "module.wasm"))),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    },
    notice: [
      `${CITEPROC}: the citation formatter of Pandoc, as ZotLit's fork ${tag} (https://github.com/aidenlx/pandoc-zotlit) changes it, GPL-2.0-or-later. Its notice, its licence and the licences of the packages and the libraries in it follow.`,
      ...licences.map((text) => text.trim().replaceAll("*/", "* /")),
    ].join("\n\n"),
  };
}
