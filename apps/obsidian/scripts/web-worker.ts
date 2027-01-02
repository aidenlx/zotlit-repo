import { fileURLToPath } from "node:url";
import type { Plugin, UserConfig } from "vite";

import { effectEntry, effectEntryCheck } from "@zotlit/plugin-kernel/vite";
import { ZOTLIT_FLOOR } from "@zotlit/plugin-kernel/worker/zotlit-floor.ts";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import type {
  EmbeddedWorkerOptions,
  ScriptPack,
} from "@zotlit/scripts/shell/embedded-worker";
import { NO_FILLS } from "@zotlit/scripts/shell/floor-apis";
import { FLOOR_PIECE_URL_GLOBAL } from "@zotlit/zotero-reads/contract/web-worker.ts";

import { contractIRAlias, workerContractIR } from "./contract-ir.ts";
import {
  MOBILE_FLOOR_TARGETS,
  ZOTLIT_WORKER_FLOOR_APIS,
} from "./floor-targets.ts";

const sourceDir = (module: string) =>
  fileURLToPath(new URL(".", import.meta.resolve(module)));

const WEB_ROOT = fileURLToPath(
  new URL("../src/worker/zotero-reads-web-root.ts", import.meta.url),
);
const WEB_SOURCES = [
  fileURLToPath(new URL("../src/worker/", import.meta.url)),
  sourceDir("@zotlit/query-views/worker/item-query/job.ts"),
  sourceDir("@zotlit/zotero-reads/worker/serve-web.ts"),
];
export const FLOOR_FILL: EmbeddedWorkerOptions["fill"] = {
  start: fileURLToPath(
    new URL("../src/worker/start-after-fill.ts", import.meta.url),
  ),
  scriptUrlGlobal: FLOOR_PIECE_URL_GLOBAL,
};

const WASM_GLUE = [/[\\/]@sqlite\.org[\\/]sqlite-wasm[\\/]dist[\\/]/];

// The glue code of the dependency reads its own URL, which a bundled Worker lacks.
function wasmGlueUrls(): Plugin {
  return {
    name: "wasm-glue-urls",
    enforce: "pre",
    transform(code, id) {
      if (!WASM_GLUE.some((glue) => glue.test(id))) return null;
      return {
        code: code.replaceAll("import.meta.url", "globalThis.location.href"),
        map: null,
      };
    },
  };
}

const webConfig = (mode: string) => {
  const isProd = mode === "production";
  return {
    mode,
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    minify: isProd,
    sourcemap: isProd ? false : ("inline" as const),
    target: MOBILE_FLOOR_TARGETS,
  };
};

export function webWorkerRoot(
  mode: string,
  pack: ScriptPack | undefined,
): EmbeddedWorkerOptions {
  const config = webConfig(mode);
  return {
    id: "virtual:zotero-reads-web-worker",
    entry: WEB_ROOT,
    runtime: RUNTIMES.webWorker,
    form: "script",
    ...(pack && { pack }),
    fill: FLOOR_FILL,
    floorApis: { ...ZOTLIT_WORKER_FLOOR_APIS, floor: ZOTLIT_FLOOR },
    config: {
      ...config,
      resolve: { alias: contractIRAlias },
      plugins: [
        workerContractIR(),
        wasmGlueUrls(),
        effectEntry("worker", { scopes: WEB_SOURCES }),
        effectEntryCheck("worker"),
      ],
    },
  };
}

export function floorPieceRoot(mode: string): EmbeddedWorkerOptions {
  return {
    id: "virtual:floor-piece",
    entry: {
      fills: ZOTLIT_FLOOR,
      from: fileURLToPath(
        import.meta.resolve("@zotlit/plugin-kernel/worker/zotlit-floor.ts"),
      ),
    },
    runtime: RUNTIMES.webWorker,
    form: "deflated",
    config: webConfig(mode),
  };
}

export function attachmentStoreRoot(
  mode: string,
  pack: ScriptPack | undefined,
): EmbeddedWorkerOptions {
  const isProd = mode === "production";
  return {
    id: "virtual:attachment-store-worker",
    entry: fileURLToPath(
      new URL("../src/worker/attachment-store-root.ts", import.meta.url),
    ),
    runtime: RUNTIMES.webWorker,
    form: "script",
    ...(pack && { pack }),
    floorApis: { ...ZOTLIT_WORKER_FLOOR_APIS, floor: NO_FILLS },
    config: {
      mode,
      define: { "process.env.NODE_ENV": JSON.stringify(mode) },
      plugins: [
        effectEntry("worker", {
          scopes: [
            fileURLToPath(new URL("../src/worker/", import.meta.url)),
            sourceDir(
              "@zotlit/plugin-services/worker/attachment-file/serve.ts",
            ),
          ],
        }),
        effectEntryCheck("worker"),
      ],
      minify: isProd,
      sourcemap: isProd ? false : "inline",
      target: MOBILE_FLOOR_TARGETS,
    },
  };
}

export function scriptRoot(
  name: "citation-parse" | "citation-engine" | "webp-encoder",
  {
    mode,
    pack,
    scopes,
    ...base
  }: Pick<UserConfig, "define" | "resolve"> & {
    readonly mode: string;
    readonly pack: ScriptPack | undefined;
    readonly scopes: readonly string[];
  },
): EmbeddedWorkerOptions {
  const isProd = mode === "production";
  return {
    id: `virtual:${name}-worker`,
    entry: fileURLToPath(
      new URL(`../src/worker/${name}-root.ts`, import.meta.url),
    ),
    runtime: RUNTIMES.webWorker,
    form: "script",
    ...(pack && { pack }),
    floorApis: { ...ZOTLIT_WORKER_FLOOR_APIS, floor: NO_FILLS },
    config: {
      ...base,
      mode,
      plugins: [effectEntry("worker", { scopes }), effectEntryCheck("worker")],
      minify: isProd,
      sourcemap: isProd ? false : "inline",
      target: MOBILE_FLOOR_TARGETS,
    },
  };
}
