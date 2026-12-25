import { regex } from "@zotlit/config/regex";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { build, parseSync } from "vite";

import { encodeFileGroup } from "@zotlit/resource-pack/file-group.ts";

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

const PDFJS_WORKER_ALLOW = [
  {
    api: "ImageDecoder",
    module: "pdfjs/dist/pdf.worker.mjs",
    reason:
      "pdf.js tests typeof ImageDecoder and decodes in JavaScript without it",
    uses: 4,
  },
];

async function workerSource(
  entry: string,
  name: string,
  allow: typeof PDFJS_WORKER_ALLOW = [],
): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    plugins: [
      floorApis({
        missing: missingAtFloor(mobileFloor),
        floor: NO_FILLS,
        allow,
      }),
    ],
    build: {
      write: false,
      reportCompressedSize: false,
      emptyOutDir: false,
      copyPublicDir: false,
      minify: true,
      target: readerFloor,
      lib: { entry, formats: ["iife"], name },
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
  if (!chunk) throw new Error(`The worker build of ${entry} emitted no chunk`);
  const forbidden = FORBIDDEN.exec(chunk.code);
  if (forbidden) {
    throw new Error(
      `The worker bundle of ${entry} contains ${forbidden.groups.module ? `require("${forbidden.groups.module}")` : forbidden.groups.script}, which a classic blob worker cannot run`,
    );
  }
  const above = aboveFloorSyntax(
    parseSync("pdf.worker.js", chunk.code).program,
  );
  if (above.length > 0) {
    throw new Error(floorSyntaxError(`The worker bundle of ${entry}`, above));
  }
  return chunk.code;
}

const dist = join(dirname(require.resolve("@zotlit/pdfjs/package.json")), "dist");

const PDFJS_DATA: Readonly<Record<string, RegExp>> = {
  cmaps: /\.bcmap$/,
  standard_fonts: /\.(?:pfb|ttf)$/,
  wasm: /^(?:jbig2|openjpeg)\.wasm$/,
};

async function pdfjsData(): Promise<Uint8Array<ArrayBuffer>> {
  const files = new Map<string, Uint8Array>();
  for (const [folder, pattern] of Object.entries(PDFJS_DATA)) {
    const names = (await readdir(join(dist, folder)))
      .filter((name) => pattern.test(name))
      .toSorted();
    for (const name of names) {
      files.set(`${folder}/${name}`, await readFile(join(dist, folder, name)));
    }
  }
  return encodeFileGroup(files);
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

const packOutput = join(output, "pack");
await mkdir(packOutput, { recursive: true });
await writeFile(
  join(packOutput, "pdfjs-worker.js"),
  await workerSource(
    require.resolve("@zotlit/pdfjs/worker"),
    "zprPdfjsWorker",
    PDFJS_WORKER_ALLOW,
  ),
);
await writeFile(join(packOutput, "pdfjs-data.bin"), await pdfjsData());
await writeFile(
  join(output, "pack-worker-source.ts"),
  `export default ${JSON.stringify(
    await workerSource(
      join(packageRoot, "src/obsidian/pdfjs-pack-worker.ts"),
      "zprPackWorker",
    ),
  )};\n`,
);
await writeFile(
  join(output, "images.ts"),
  `export const annotationIcons: Readonly<Record<string, string>> = ${JSON.stringify(await annotationIcons(), null, 2)};\n`,
);
