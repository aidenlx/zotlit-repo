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
import { floorApis, missingAtFloor } from "@zotlit/scripts/shell/floor-apis";
import { aboveFloorSyntax } from "@zotlit/scripts/shell/floor-syntax";

import { WORKER_ALLOW, WORKER_FILLS, WORKER_FLOOR } from "./worker-floor.ts";

const packageRoot = resolve(import.meta.dirname, "..");
const output = join(packageRoot, "src/generated");
const require = createRequire(join(packageRoot, "package.json"));
const workerEntry = require.resolve("@zotlit/pdfjs/worker");
const entryId = join(import.meta.dirname, "pdfjs-worker-entry.js");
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
      {
        name: "pdfjs-worker-entry",
        resolveId: (id) => (id === entryId ? id : null),
        load: (id) =>
          id === entryId
            ? [...WORKER_FILLS, workerEntry]
                .map((module) => `import ${JSON.stringify(module)};`)
                .join("\n")
            : null,
      },
      floorApis({
        missing: missingAtFloor(mobileFloor),
        floor: WORKER_FLOOR,
        allow: WORKER_ALLOW,
      }),
    ],
    build: {
      write: false,
      reportCompressedSize: false,
      emptyOutDir: false,
      copyPublicDir: false,
      minify: true,
      target: readerFloor,
      lib: { entry: entryId, formats: ["iife"], name: "zprPdfjsWorker" },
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
    throw new Error(
      `The PDF.js worker bundle holds syntax that the Mobile floor cannot parse:\n${above.join("\n")}`,
    );
  }
  return chunk.code;
}

function packed(bytes: Uint8Array): string {
  return deflateRawSync(bytes, {
    level: constants.Z_BEST_COMPRESSION,
  }).toString("base64");
}

async function wasmPacked(name: string): Promise<string> {
  return packed(
    await readFile(require.resolve(`@zotlit/pdfjs/wasm/${name}.wasm`)),
  );
}

async function annotationIcons(): Promise<Record<string, string>> {
  const folder = join(
    dirname(require.resolve("@zotlit/pdfjs/package.json")),
    "dist/images",
  );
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
await writeFile(
  join(output, "wasm.ts"),
  `export const jbig2 = ${JSON.stringify(await wasmPacked("jbig2"))};\nexport const openjpeg = ${JSON.stringify(await wasmPacked("openjpeg"))};\n`,
);
await writeFile(
  join(output, "images.ts"),
  `export const annotationIcons: Readonly<Record<string, string>> = ${JSON.stringify(await annotationIcons(), null, 2)};\n`,
);
