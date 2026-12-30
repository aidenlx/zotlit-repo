import type { FileReadsConfig } from "#contract/rpc.ts";
import type { FileSystem } from "effect";
import { Effect, Layer, Logger, Ref } from "effect";
import { RpcServer, RpcWorker } from "effect/rpc";

import {
  layerLibraryLogPort,
  makePortLogger,
} from "@zotlit/plugin-kernel/worker/effect-log-port.ts";
import type { NativeAddonStatus } from "@zotlit/plugin-kernel/worker/native-addon-status.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { Connection } from "./connection.ts";
import type { HandlersOptions } from "./handlers.ts";
import { handlersLayer } from "./handlers.ts";
import type { ItemSearch } from "./item-search.ts";
import type { PdfTextsLayer } from "./pdf-texts.ts";
import type { WorkerScope } from "./worker-launch.ts";
import { launchWorker } from "./worker-launch.ts";

import { WorkerInitSchema, ZoteroReads } from "#contract/rpc.ts";

export interface ZoteroReadsWorkerHost {
  readonly connection: (spawn: {
    readonly config: FileReadsConfig;
    readonly snapshotOwner: string;
    readonly deferOpen: boolean;
    readonly nativeAddon: NativeAddonStatus;
  }) => Layer.Layer<Connection, never, FileSystem.FileSystem>;
  readonly handlers: Pick<HandlersOptions, "queryJobs" | "snapshotRevision">;
  readonly fileSystem: Layer.Layer<FileSystem.FileSystem>;
  readonly itemSearch: (
    initial: FileReadsConfig,
  ) => Layer.Layer<ItemSearch, never, Connection>;
  readonly pdfTexts: (initial: FileReadsConfig) => PdfTextsLayer;
}

export function serveZoteroReads(
  scope: WorkerScope,
  host: ZoteroReadsWorkerHost,
): void {
  const handlers = Layer.unwrap(
    RpcWorker.initialMessage(WorkerInitSchema).pipe(
      cannotFail(
        "The host sends the initial message that this Worker's schema decodes, in the same build",
      ),
      Effect.map(
        ({ logs, snapshotOwner, deferOpen, nativeAddon, ...config }) => {
          const level = Ref.makeUnsafe(config.logLevel);
          return handlersLayer({
            ...host.handlers,
            applyLogLevel: (next) => Ref.set(level, next),
            itemSearch: host.itemSearch(config),
            pdfTexts: host.pdfTexts(config),
          }).pipe(
            Layer.provide(
              host.connection({
                config,
                snapshotOwner,
                deferOpen,
                nativeAddon,
              }),
            ),
            Layer.provide(Logger.layer([makePortLogger(logs, level)])),
            Layer.provide(layerLibraryLogPort),
            Layer.provide(host.fileSystem),
          );
        },
      ),
    ),
  );
  launchWorker(
    scope,
    RpcServer.layer(ZoteroReads).pipe(Layer.provide(handlers)),
  );
}
