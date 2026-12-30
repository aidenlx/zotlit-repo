import * as BrowserWorkerRunner from "@effect/platform-browser/BrowserWorkerRunner";
import { Effect, Layer } from "effect";
import { RpcServer } from "effect/rpc";

import { layerCitationEngineHandlers } from "@zotlit/citations/worker/citation-engine/handlers.ts";
import { CitationEngineRpc } from "@zotlit/citations/worker/citation-engine/rpc.ts";

RpcServer.layer(CitationEngineRpc, { disableTracing: true }).pipe(
  Layer.provide(layerCitationEngineHandlers()),
  Layer.provide(
    RpcServer.layerProtocolWorkerRunner.pipe(
      Layer.provide(BrowserWorkerRunner.layer),
    ),
  ),
  Layer.launch,
  Effect.runFork,
);
