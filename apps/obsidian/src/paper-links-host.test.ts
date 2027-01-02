import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { Effect, Layer, Redacted, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { PaperLinks } from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";
import type {
  Feature,
  ServiceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import { features } from "./features.ts";
import { mobileStandIns } from "./mobile/stand-ins.ts";

const layerOf = <I, R>(
  groups: readonly ServiceGroup[],
  tag: Context.Key<I, unknown>,
): Layer.Layer<I, never, R> => {
  const group = groups.find(({ provides }) => provides.includes(tag));
  if (!group) throw new Error(`No group provides ${tag.key}`);
  return group.layer as Layer.Layer<I>;
};

const askedBy = (groups: readonly ServiceGroup[]) =>
  Effect.gen(function* () {
    const asked = new Set<string>();
    const note = (what: string) => Effect.sync(() => void asked.add(what));
    const layer = layerOf<
      PaperLinks,
      HttpClient.HttpClient | LibrarySource | ZoteroLocalApi
    >(groups, PaperLinks).pipe(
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
              access: { userID: 42, library: null, groups: {} },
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
      ]),
    );
    yield* PaperLinks.use((links) =>
      links.attachToNew("FGRE2345", "On Widgets"),
    ).pipe(Effect.provide(layer));
    return [...asked];
  });

it.effect.each([
  [
    "a computer",
    features.flatMap(({ services }: Feature) => services),
    ["the Zotero on this computer"],
  ],
  ["a phone", mobileStandIns, ["api.zotero.org"]],
] as const)(
  "moves a file on %s only through the Zotero of that host",
  ([, groups, asked]) =>
    Effect.gen(function* () {
      const answer = yield* askedBy(groups);
      expect(answer).toEqual(asked);
    }),
);
