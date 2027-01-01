import { readFile } from "node:fs/promises";
import { join } from "node:path";

import pandoc from "@zotlit/pandoc/provenance.json" with { type: "json" };
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import type { PackSource } from "@zotlit/resource-pack/writer.ts";
import { pandocLicences, pinOf } from "@zotlit/scripts/shell/pack-build";

const CITEPROC = "citeproc";

export async function citeprocEntry(
  pins: PackPins,
  packageDir: string,
): Promise<{ readonly source: PackSource; readonly notice: string }> {
  const { tag, commit } = JSON.parse(
    await readFile(join(packageDir, "provenance.json"), "utf8"),
  ) as { readonly tag: string; readonly commit: string };
  const pin = pinOf(pins, CITEPROC);
  if (tag !== pin.version)
    throw new Error(
      `The installed @zotlit/citeproc is ${tag}, and the pin of "${CITEPROC}" is ${pin.version}`,
    );
  if (commit !== pandoc.commit)
    throw new Error(
      `@zotlit/citeproc uses ${commit} and @zotlit/pandoc uses ${pandoc.commit}. Install both packages from the same commit.`,
    );
  return {
    source: {
      name: CITEPROC,
      bytes: new Uint8Array(await readFile(join(packageDir, "module.wasm"))),
      sha256: pin.sha256,
      upstreamVersion: pin.version,
    },
    notice: [
      `${CITEPROC}: the citation formatter of Pandoc, as ZotLit's fork ${tag} (https://github.com/aidenlx/pandoc-zotlit) changes it, GPL-2.0-or-later. Its notice, its licence and the licences of the packages and the libraries in it follow.`,
      await pandocLicences(packageDir),
    ].join("\n\n"),
  };
}
