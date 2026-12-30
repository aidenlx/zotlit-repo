import * as BrowserWorkerRunner from "@effect/platform-browser/BrowserWorkerRunner";
import { Duration, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { RpcServer } from "effect/rpc";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { constants, gzipSync } from "node:zlib";

import type {
  CitationEngineApi,
  CitationEngineOptions,
} from "#obsidian/citation-engine/engine.ts";
import { makeCitationEngine } from "#obsidian/citation-engine/engine.ts";
import { layerCitationEngineHandlers } from "#worker/citation-engine/handlers.ts";
import { CitationEngineRpc } from "#worker/citation-engine/rpc.ts";

export const CITEPROC_PATH = createRequire(import.meta.url).resolve(
  "@zotlit/citeproc/module.wasm",
);

export function spawnWithHandlers(
  handlers: ReturnType<typeof layerCitationEngineHandlers>,
): Worker {
  const { port1, port2 } = new MessageChannel();
  const running = RpcServer.layer(CitationEngineRpc, {
    disableTracing: true,
  }).pipe(
    Layer.provide(handlers),
    Layer.provide(RpcServer.layerProtocolWorkerRunner),
    Layer.provide(BrowserWorkerRunner.layerMessagePort(port1)),
    Layer.launch,
    Effect.runFork,
  );
  const worker: Pick<
    Worker,
    "postMessage" | "addEventListener" | "removeEventListener" | "terminate"
  > = Object.assign(port2, {
    terminate: () => {
      Effect.runFork(Fiber.interrupt(running));
      port1.close();
      port2.close();
    },
  });
  return worker as Worker;
}

export const spawnInProcess = () =>
  spawnWithHandlers(layerCitationEngineHandlers());

export const packedCiteproc = Effect.promise(async () =>
  new TextEncoder().encode(
    gzipSync(await readFile(CITEPROC_PATH), {
      level: constants.Z_BEST_SPEED,
    }).toString("base64"),
  ),
);

export const makeInProcessCitationEngine = (
  options: Partial<CitationEngineOptions<never>> = {},
) =>
  makeCitationEngine({
    workerSource: Effect.succeed(""),
    packedModule: packedCiteproc,
    idleTimeToLive: Duration.infinity,
    spawn: spawnInProcess,
    ...options,
  });

export async function openCitationEngine(): Promise<
  CitationEngineApi<never> & AsyncDisposable
> {
  const scope = Scope.makeUnsafe();
  const engine = await Effect.runPromise(
    makeInProcessCitationEngine().pipe(Scope.provide(scope)),
  );
  return {
    ...engine,
    [Symbol.asyncDispose]: () =>
      Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
