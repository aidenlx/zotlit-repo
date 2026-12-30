import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Effect, Layer, Stream } from "effect";

import { cloneByCopy } from "@zotlit/obsidian-desktop/__fixtures__/clone-file.ts";
import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import {
  layerZoteroReads,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import type { FileReadsConfig } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerLocalItemSearch } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { layerSource } from "@zotlit/zotero-reads/desktop/source.ts";
import { makeInProcessClient } from "@zotlit/zotero-reads/worker/in-process.ts";

import { deviceDisk } from "#__fixtures__/device-disk.ts";
import {
  localEditAccess,
  presentLocalZotero,
} from "#obsidian/annotation-repository/online/local-access.ts";
import { localRows } from "#obsidian/annotation-repository/online/local-rows.ts";
import { localZotero } from "#obsidian/annotation-repository/online/local-zotero.ts";
import { layerUnsentSender } from "#obsidian/annotation-repository/online/sender.ts";
import { layerOnlineAnnotationRepository } from "#obsidian/annotation-repository/online/service.ts";
import { layerUnsentAnnotations } from "#obsidian/annotation-repository/online/unsent-annotations.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";

const NO_HTTP = layerFakeFetch(() => {
  throw new Error("The local Zotero has a service of its own");
});

export const sharedRepository = (
  disk: ReturnType<typeof deviceDisk>,
  notifier: Layer.Layer<Notifier>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const api = yield* ZoteroLocalApi;
      const rows = yield* localRows;
      const access = localEditAccess(api, rows);
      const zotero = yield* localZotero(api, Stream.never);
      const reads = yield* ZoteroReads;
      const present = presentLocalZotero(reads, api);
      return layerOnlineAnnotationRepository({ access, rows, present }).pipe(
        Layer.provide(layerUnsentSender(zotero)),
        Layer.provide(layerUnsentAnnotations(disk.open)),
      );
    }),
  ).pipe(Layer.provide([notifier, NO_HTTP]));

export const sharedRepositoryOver = Effect.fnUntraced(function* (options: {
  readonly databasePath: string;
  readonly api: ZoteroLocalApi["Service"];
}) {
  const config: FileReadsConfig = {
    databasePath: options.databasePath,
    sourceId: null,
    readMode: "auto",
    autoRefresh: false,
    logLevel: null,
  };
  const file = yield* Layer.build(
    layerSource({ clone: cloneByCopy, initial: config }).pipe(
      Layer.provideMerge(NodeFileSystem.layer),
    ),
  );
  const reads = layerZoteroReads(
    makeInProcessClient({
      snapshotRevision,
      itemSearch: layerLocalItemSearch(config),
    }).pipe(Effect.provideContext(file)),
  );
  const services = yield* Layer.build(
    sharedRepository(deviceDisk(), testNotifier().layer).pipe(
      Layer.provide([
        reads,
        Layer.succeed(ZoteroLocalApi, options.api),
        Layer.succeed(
          ExcerptImageService,
          stubService<ExcerptImageService["Service"]>("ExcerptImageService", {
            stored: () => Effect.succeed(null),
          }),
        ),
        Layer.succeed(
          ZoteroPref,
          stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.succeed({
              dataDir: "/Zotero",
              baseAttachmentPath: null,
            } as ZoteroPrefSnapshot),
          }),
        ),
      ]),
    ),
  );
  return yield* AnnotationRepository.pipe(Effect.provideContext(services));
});
