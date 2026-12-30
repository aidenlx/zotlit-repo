import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { pandocRelease } from "@zotlit/pandoc-pack/pandoc-release.ts";
import type { PandocMessage } from "@zotlit/pandoc-pack/worker/protocol.ts";
import { servePandoc } from "@zotlit/pandoc-pack/worker/serve.ts";

import type { PandocWorkerPort } from "#core/pandoc/worker-host.ts";
import { startPandocWorker } from "#core/pandoc/worker-host.ts";
import { PandocExportEngine } from "#obsidian/pandoc/engine.ts";

export async function readPandocBinary(): Promise<Uint8Array<ArrayBuffer>> {
  return Uint8Array.from(
    await readFile(join(await pandocRelease(), "pandoc.wasm")),
  );
}

export function spawnPandocInProcess(): PandocWorkerPort {
  const scope: Parameters<typeof servePandoc>[0] = { onmessage: null };
  servePandoc(scope);
  return {
    onerror: null,
    postMessage: (data: PandocMessage) => {
      void scope.onmessage?.(new MessageEvent("message", { data }));
    },
    terminate: () => {
      scope.onmessage = null;
    },
  };
}

export async function openExportEngine(): Promise<PandocExportEngine> {
  return new PandocExportEngine(
    await startPandocWorker(
      { binary: await readPandocBinary(), script: new Uint8Array() },
      spawnPandocInProcess,
    ),
  );
}
