import { regex } from "@zotlit/config/regex";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { constants, deflateRawSync } from "node:zlib";
import { build, parseSync } from "vite";

import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import {
  floorApis,
  missingAtFloor,
  NO_FILLS,
} from "@zotlit/scripts/shell/floor-apis";
import {
  aboveFloorSyntax,
  floorSyntaxError,
} from "@zotlit/scripts/shell/floor-syntax";

const packageRoot = resolve(import.meta.dirname, "..");
const output = join(packageRoot, "src/generated");
const require = createRequire(join(packageRoot, "package.json"));
const workerEntry = require.resolve("@zotlit/pdfjs/worker");
const mobileFloor = parseMobileFloor(
  JSON.parse(
    await readFile(
      join(await getWorkspaceRoot(packageRoot), "apps/reader/package.json"),
      "utf8",
    ),
  ),
);
const readerFloor = mobileFloorTargets(mobileFloor);

const FORBIDDEN = regex(
  `\\brequire\\(\\s*["'](?<module>obsidian|electron)["']\\s*\\)|(?<script>document\\.currentScript)`,
);

async function workerSource(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    plugins: [
      floorApis({
        missing: missingAtFloor(mobileFloor),
        floor: NO_FILLS,
        allow: [
          {
            api: "ImageDecoder",
            module: "pdfjs/dist/pdf.worker.mjs",
            reason:
              "pdf.js tests typeof ImageDecoder and decodes in JavaScript without it",
            uses: 4,
          },
        ],
      }),
    ],
    build: {
      write: false,
      reportCompressedSize: false,
      emptyOutDir: false,
      copyPublicDir: false,
      minify: true,
      target: readerFloor,
      lib: { entry: workerEntry, formats: ["iife"], name: "zprPdfjsWorker" },
      rolldownOptions: {
        transform: { define: { "import.meta": "{}" } },
        output: { codeSplitting: false },
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunk = outputs
    .flatMap((item) => ("output" in item ? item.output : []))
    .find((item) => item.type === "chunk");
  if (!chunk) throw new Error("The PDF.js worker build emitted no chunk");
  const forbidden = FORBIDDEN.exec(chunk.code);
  if (forbidden) {
    throw new Error(
      `The PDF.js worker bundle contains ${forbidden.groups.module ? `require("${forbidden.groups.module}")` : forbidden.groups.script}, which a classic blob worker cannot run`,
    );
  }
  const above = aboveFloorSyntax(
    parseSync("pdf.worker.js", chunk.code).program,
  );
  if (above.length > 0) {
    throw new Error(floorSyntaxError("The PDF.js worker bundle", above));
  }
  return chunk.code;
}

function packed(bytes: Uint8Array): string {
  return deflateRawSync(bytes, {
    level: constants.Z_BEST_COMPRESSION,
  }).toString("base64");
}

const dist = join(dirname(require.resolve("@zotlit/pdfjs/package.json")), "dist");

async function packedFiles(
  folder: string,
  names: readonly string[],
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of names) {
    files[name] = packed(await readFile(join(dist, folder, name)));
  }
  return files;
}

async function filesOf(folder: string, pattern: RegExp): Promise<string[]> {
  return (await readdir(join(dist, folder)))
    .filter((name) => pattern.test(name))
    .toSorted();
}

async function annotationIcons(): Promise<Record<string, string>> {
  const folder = join(dist, "images");
  const icons: Record<string, string> = {};
  for (const name of (await readdir(folder)).toSorted()) {
    if (!name.startsWith("annotation-") || !name.endsWith(".svg")) continue;
    const bytes = await readFile(join(folder, name));
    icons[name] = `data:image/svg+xml;base64,${bytes.toString("base64")}`;
  }
  return icons;
}

await mkdir(output, { recursive: true });
await writeFile(
  join(output, "worker-source.ts"),
  `export default ${JSON.stringify(packed(Buffer.from(await workerSource())))};\n`,
);
const pdfjsData = {
  cMapUrl: await packedFiles("cmaps", await filesOf("cmaps", /\.bcmap$/)),
  standardFontDataUrl: await packedFiles(
    "standard_fonts",
    await filesOf("standard_fonts", /\.(?:pfb|ttf)$/),
  ),
  wasmUrl: await packedFiles("wasm", ["jbig2.wasm", "openjpeg.wasm"]),
};
await writeFile(
  join(output, "pdfjs-data.ts"),
  `export const pdfjsData: Readonly<Record<string, Readonly<Record<string, string>>>> = ${JSON.stringify(pdfjsData)};\n`,
);
await writeFile(
  join(output, "images.ts"),
  `export const annotationIcons: Readonly<Record<string, string>> = ${JSON.stringify(await annotationIcons(), null, 2)};\n`,
);
