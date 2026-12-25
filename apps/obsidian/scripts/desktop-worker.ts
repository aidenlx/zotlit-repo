import { fileURLToPath } from "node:url";
import type { UserConfig } from "vite";

import { effectEntry, effectEntryCheck } from "@zotlit/plugin-kernel/vite";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import type {
  EmbeddedWorkerOptions,
  ScriptPack,
} from "@zotlit/scripts/shell/embedded-worker";

import { pluginCode } from "./build-base.ts";
import { workerContractIR } from "./contract-ir.ts";

export function pdfOutlineRoot(
  mode: string,
  pack: ScriptPack | undefined,
): EmbeddedWorkerOptions {
  const isProd = mode === "production";
  return {
    id: "virtual:pdf-outline-worker",
    entry: fileURLToPath(
      import.meta.resolve("@zotlit/pdf-outline/worker/root.ts"),
    ),
    runtime: RUNTIMES.webWorker,
    form: "script",
    ...(pack && { pack }),
    config: {
      mode,
      minify: isProd,
      sourcemap: isProd ? false : "inline",
      target: "es2025",
    },
  };
}

export function desktopReadsRoot(
  mode: string,
  base: Pick<UserConfig, "define" | "resolve">,
  pack: ScriptPack | undefined,
): EmbeddedWorkerOptions {
  const isProd = mode === "production";
  return {
    id: "virtual:zotero-reads-worker",
    entry: fileURLToPath(
      new URL("../src/services/zotero-reads/worker.ts", import.meta.url),
    ),
    runtime: RUNTIMES.desktopWorker,
    form: "script",
    ...(pack && { pack }),
    config: {
      ...base,
      mode,
      plugins: [
        workerContractIR(),
        effectEntry("worker", { scopes: pluginCode }),
        effectEntryCheck("worker"),
      ],
      minify: isProd,
      sourcemap: isProd ? false : "inline",
      target: "es2025",
    },
  };
}
