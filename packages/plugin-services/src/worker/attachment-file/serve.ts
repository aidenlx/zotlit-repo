import * as BrowserWorkerRunner from "@effect/platform-browser/BrowserWorkerRunner";
import { Effect, Layer } from "effect";
import { RpcServer, RpcWorker } from "effect/rpc";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { layerAttachmentStoreHandlers } from "./handlers.ts";
import { opfsFolder } from "./opfs-folder.ts";
import { AttachmentStoreInit, AttachmentStoreRpc } from "./rpc.ts";

const layerOpfsHandlers = Layer.unwrap(
  RpcWorker.initialMessage(AttachmentStoreInit).pipe(
    cannotFail(
      "The page client sends the initial message that this Worker's schema decodes, in the same build",
    ),
    Effect.flatMap((init) => opfsFolder(init.folder)),
    Effect.map((folder) => layerAttachmentStoreHandlers(folder)),
  ),
);

/** Serves the attachment file store in the Worker that calls it. */
export function serveAttachmentStore(): void {
  RpcServer.layer(AttachmentStoreRpc, { disableTracing: true }).pipe(
    Layer.provide(layerOpfsHandlers),
    Layer.provide(
      RpcServer.layerProtocolWorkerRunner.pipe(
        Layer.provide(BrowserWorkerRunner.layer),
      ),
    ),
    Layer.launch,
    Effect.runFork,
  );
}
