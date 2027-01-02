import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { DateTime, Effect, Layer, Redacted, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import {
  databaseOf,
  layerDatabaseReads,
} from "@zotlit/plugin-services/obsidian/zotero-writes/__fixtures__/database-reads.ts";
import { LastReads } from "@zotlit/plugin-services/obsidian/zotero-writes/last-reads.ts";
import type {
  Feature,
  ServiceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { features } from "./features.ts";
import { mobileStandIns } from "./mobile/stand-ins.ts";

const SERVER_ID = "XmplSrv00Id1";

const layerOf = <I, R>(
  groups: readonly ServiceGroup[],
  tag: Context.Key<I, unknown>,
): Layer.Layer<I, never, R> => {
  const group = groups.find(({ provides }) => provides.includes(tag));
  if (!group) throw new Error(`No group provides ${tag.key}`);
  return group.layer as Layer.Layer<I>;
};

const askedBy = (groups: readonly ServiceGroup[], attachmentKey: string) =>
  Effect.gen(function* () {
    const asked = new Set<string>();
    const note = (what: string) => Effect.sync(() => void asked.add(what));
    const layer = layerOf<
      LastReads,
      HttpClient.HttpClient | LibrarySource | ZoteroLocalApi | ZoteroReads
    >(groups, LastReads).pipe(
      Layer.provide([
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.as(
              note(new URL(request.url).host),
              HttpClientResponse.fromWeb(
                request,
                new Response("Not found", { status: 404 }),
              ),
            ),
          ),
        ),
        Layer.succeed(
          LibrarySource,
          stubService<LibrarySource["Service"]>("LibrarySource", {
            active: "web-api",
            access: Effect.succeed({
              kind: "known",
              access: {
                userID: 42,
                library: { access: "edit", notes: false },
                groups: {},
              },
            }),
            checkAccess: Effect.succeed(null),
            webApi: Effect.succeed({
              baseUrl: "https://api.zotero.org",
              apiKey: Redacted.make("invented0key"),
            }),
          }),
        ),
        Layer.mock(ZoteroLocalApi, {
          state: Effect.succeed({ kind: "probing" } as const),
          probe: note("the Zotero on this computer"),
          demandSource: Effect.succeed(null),
          changes: Stream.never,
        }),
        layerDatabaseReads(
          databaseOf({ userID: 42, localUserKey: null, serverID: SERVER_ID }),
        ),
      ]),
    );
    yield* LastReads.use((reads) =>
      reads.record({
        attachmentKey,
        instant: DateTime.makeUnsafe("2026-09-16T15:52:21.600Z"),
        serverID: SERVER_ID,
      }),
    ).pipe(Effect.provide(layer));
    return [...asked];
  });

it.effect.each([
  [
    "a computer, My Library",
    features.flatMap(({ services }: Feature) => services),
    "RGRPDF24",
    ["the Zotero on this computer"],
  ],
  [
    "a computer, a group",
    features.flatMap(({ services }: Feature) => services),
    "RGRPDF24g7",
    ["the Zotero on this computer"],
  ],
  ["a phone", mobileStandIns, "RGRPDF24", ["api.zotero.org"]],
] as const)(
  "sends a last read on %s only through the Zotero of that host",
  ([, groups, attachmentKey, asked]) =>
    Effect.gen(function* () {
      const answer = yield* askedBy(groups, attachmentKey);
      expect(answer).toEqual(asked);
    }),
);
