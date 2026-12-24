import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import provenance from "@zotlit/pdfjs/provenance.json" with { type: "json" };

const packageRoot = resolve(import.meta.dirname, "..");
await mkdir(join(packageRoot, "src/generated"), { recursive: true });
await writeFile(
  join(packageRoot, "src/generated/pdfjs-build.ts"),
  `export const pdfjsBuild = ${JSON.stringify(provenance.commit)};\n`,
);
