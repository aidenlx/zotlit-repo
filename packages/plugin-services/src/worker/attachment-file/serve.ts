import * as BrowserWorkerRunner from "@effect/platform-browser/BrowserWorkerRunner";
import { Effect, Layer } from "effect";
import { RpcServer, RpcWorker } from "effect/rpc";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { serveFolder } from "./folder-owner.ts";
import { opfsFolder } from "./opfs-folder.ts";
import { AttachmentStoreInit } from "./rpc.ts";

export function serveAttachmentStore(): void {
  Effect.gen(function* () {
    const init = yield* RpcWorker.initialMessage(AttachmentStoreInit).pipe(
      cannotFail("The page client and the Worker use the same schema"),
    );
    const folder = yield* opfsFolder(init.folder);
    return yield* serveFolder(`zotlit:${init.folder.join("/")}`, folder);
  }).pipe(
    Effect.provide(
      RpcServer.layerProtocolWorkerRunner.pipe(
        Layer.provide(BrowserWorkerRunner.layer),
      ),
    ),
    Effect.runFork,
  );
}
