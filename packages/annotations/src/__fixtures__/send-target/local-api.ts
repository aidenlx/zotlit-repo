import type { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { Effect, Layer, Stream } from "effect";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { inMemoryCredentials } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";
import {
  layerZoteroLocalApi,
  ZoteroLocalApi,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

export const localApiOver = Effect.fnUntraced(function* (options: {
  readonly http: Layer.Layer<ZoteroHttp>;
  readonly port: number;
  readonly credentials: ReturnType<typeof inMemoryCredentials>;
}) {
  const snapshot: ZoteroPrefSnapshot = {
    state: "ready",
    prefs: new Map(),
    resolvedProfileDir: null,
    profileDirOverride: null,
    dataDirOverride: null,
    dataDir: "/Zotero",
    databasePath: "/Zotero/zotero.sqlite",
    sourceId: "fixture-source",
    acceptedSourceIds: ["fixture-source"],
    baseAttachmentPath: null,
    httpPort: options.port,
  };
  const pref = stubService<ZoteroPref["Service"]>("ZoteroPref", {
    current: Effect.succeed(snapshot),
    changes: Stream.succeed(snapshot),
  });
  const services = yield* Layer.build(
    layerZoteroLocalApi({
      credentials: options.credentials,
      confirmGrant: Effect.succeed(true),
    }).pipe(
      Layer.provide([Layer.succeed(ZoteroPref, pref), options.http]),
    ),
  );
  return yield* ZoteroLocalApi.pipe(Effect.provideContext(services));
});
