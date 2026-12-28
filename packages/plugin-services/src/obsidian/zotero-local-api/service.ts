import type {
  LocalAnnotations,
  LocalApiAnnotation,
  LocalApiFailure,
  LocalApiResult,
  LocalItem,
  LocalWrite,
  LocalWritten,
} from "#core/zotero-local-api/wire.ts";
import type { DateTime } from "effect";
import { Context, Effect, Layer, PubSub, Stream } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";

import type {
  AuthorizedSendOptions,
  LocalApiEvent,
  LocalApiSource,
  LocalApiState,
  WriteAuthorizationNotForgotten,
  WriteAuthorizationState,
} from "./session.ts";
import { makeLocalApiSession } from "./session.ts";
import type { WriteAuthorizationStore } from "./write-authorization.ts";

import { resolvedChanged, ZoteroPref } from "#core/zotero-pref/service.ts";

export type {
  LocalAnnotations,
  LocalApiAnnotation,
  LocalApiFailure,
  LocalApiResult,
  LocalWrite,
  LocalWritten,
} from "#core/zotero-local-api/wire.ts";
export type {
  AuthorizedSendOptions,
  LocalApiSource,
  LocalApiState,
  WriteAuthorizationState,
} from "./session.ts";
export type { WriteAuthorizationStore } from "./write-authorization.ts";
export { WriteAuthorizationNotForgotten } from "./session.ts";

export class ZoteroLocalApi extends Context.Service<
  ZoteroLocalApi,
  {
    readonly demandSource: Effect.Effect<LocalApiSource | null>;
    readonly state: Effect.Effect<LocalApiState>;
    readonly probe: Effect.Effect<void>;
    writeStateFor(
      attachmentKey: string | null,
    ): Effect.Effect<WriteAuthorizationState>;
    /** The paths of the libraries that refused a write since the last probe. */
    readonly readOnlyLibraries: Effect.Effect<ReadonlySet<string>>;
    readonly remembered: Effect.Effect<boolean>;
    readonly authorize: Effect.Effect<LocalApiResult<void>>;
    readonly forgetAuthorization: Effect.Effect<
      void,
      WriteAuthorizationNotForgotten
    >;
    authorizedSend(
      request: LocalWrite,
      options?: AuthorizedSendOptions,
    ): Effect.Effect<LocalApiResult<LocalWritten>>;
    writeLastRead(
      attachmentKey: string,
      serverID: string,
      instant: DateTime.Utc,
    ): Effect.Effect<void>;
    /** Finds an item in the trash too. */
    readItem(
      itemKey: string,
      options?: Pick<AuthorizedSendOptions, "expectedServerID">,
    ): Effect.Effect<LocalApiResult<LocalItem>>;
    /** The version of the library of an item, also when the item is gone. */
    readLibraryVersion(
      itemKey: string,
      serverID: string,
    ): Effect.Effect<LocalApiResult<number>>;
    readAnnotation(
      annotationKey: string,
      attachmentKey: string,
    ): Effect.Effect<LocalApiResult<LocalApiAnnotation>>;
    listAnnotations(
      attachmentKey: string,
    ): Effect.Effect<LocalApiResult<readonly LocalApiAnnotation[]>>;
    readAnnotations(
      attachmentKey: string,
    ): Effect.Effect<LocalApiResult<LocalAnnotations>>;
    readonly changes: Stream.Stream<void>;
    readonly capabilityChanges: Stream.Stream<void>;
    readonly writeRefusals: Stream.Stream<{
      readonly failure: LocalApiFailure;
      readonly library: string;
    }>;
    readonly serverChanges: Stream.Stream<string>;
    readonly writeRefusalsRetired: Stream.Stream<void>;
  }
>()("zotlit/zotero-local-api/ZoteroLocalApi") {}

export function layerZoteroLocalApi(options: {
  readonly credentials: WriteAuthorizationStore;
  readonly confirmGrant: Effect.Effect<boolean>;
}): Layer.Layer<ZoteroLocalApi, never, ZoteroPref | ZoteroHttp> {
  return Layer.effect(
    ZoteroLocalApi,
    Effect.gen(function* () {
      const pref = yield* ZoteroPref;
      const http = yield* ZoteroHttp;
      const bus = yield* PubSub.unbounded<LocalApiEvent>();
      yield* Effect.addFinalizer(() => PubSub.shutdown(bus));
      const { resolvedPathsMoved, ...api } = yield* makeLocalApiSession({
        http,
        httpPort: Effect.map(pref.current, ({ httpPort }) => httpPort),
        bus,
        credentials: options.credentials,
        confirmGrant: options.confirmGrant,
      });
      yield* forkEach(resolvedChanged(pref), () => resolvedPathsMoved);

      const events = Stream.fromPubSub(bus);
      const byTag = <T extends LocalApiEvent["_tag"]>(tag: T) =>
        filterTag(events, tag);
      return ZoteroLocalApi.of({
        ...api,
        listAnnotations: Effect.fn("ZoteroLocalApi.listAnnotations")(
          function* (attachmentKey) {
            const read = yield* api.readAnnotations(attachmentKey);
            return "failure" in read ? read : { value: read.value.annotations };
          },
        ),
        changes: byTag("changed").pipe(Stream.as(undefined)),
        capabilityChanges: byTag("capability-changed").pipe(
          Stream.as(undefined),
        ),
        writeRefusals: byTag("write-refused").pipe(
          Stream.map(({ failure, library }) => ({ failure, library })),
        ),
        serverChanges: byTag("server-changed").pipe(
          Stream.map(({ serverID }) => serverID),
        ),
        writeRefusalsRetired: byTag("write-refusals-retired").pipe(
          Stream.as(undefined),
        ),
      });
    }).pipe(withLogCategory("zotero-local-api")),
  );
}
