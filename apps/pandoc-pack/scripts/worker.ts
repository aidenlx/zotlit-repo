import { fileURLToPath } from "node:url";

import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import { buildWorkerScript } from "@zotlit/scripts/shell/embedded-worker";

export async function exportWorkerScript(): Promise<string> {
  const { text } = await buildWorkerScript({
    id: "pandoc-export-worker",
    entry: fileURLToPath(new URL("../src/worker/root.ts", import.meta.url)),
    runtime: RUNTIMES.webWorker,
    config: {
      mode: "production",
      minify: true,
      sourcemap: false,
      target: "es2025",
    },
  });
  return text;
}
