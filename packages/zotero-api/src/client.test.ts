import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import type {
  HttpApiClient,
  HttpApiEndpoint,
  HttpApiGroup,
} from "effect/http-api";

import type { RetryDelay } from "@zotlit/shared/retry-delay";

import type { BetterBibtex, LocalRead, LocalWrite, WebApi } from "./index.ts";
import {
  localOrigin,
  makeClient,
  WEB_API_ORIGIN,
  ZoteroLocalApi,
  ZoteroWebApi,
} from "./index.ts";

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

function serve(answer: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const entry = {
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: await request.text(),
    };
    sent.push(entry);
    return answer(entry);
  };
  const run = <A, E, R>(program: Effect.Effect<A, E, R>) =>
    program.pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  return { sent, run };
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });

it("exposes no raw retry headers on decoded successes or refusals", () => {
  type Endpoint = HttpApiGroup.Endpoints<
    typeof WebApi | typeof LocalRead | typeof LocalWrite | typeof BetterBibtex
  >;
  type Success = HttpApiClient.SuccessType<HttpApiEndpoint.Success<Endpoint>>;
  type Failure = HttpApiEndpoint.Errors<Endpoint>;
  type HeaderKeys<A> = A extends { readonly headers: infer H }
    ? keyof H
    : never;
  type Keys = Lowercase<HeaderKeys<Success | Failure>>;
  expectTypeOf<Extract<"backoff" | "retry-after", Keys>>().toBeNever();

  type Limited = Extract<Failure, { body: { _tag: "TooManyRequests" } }>;
  expectTypeOf<Limited["headers"]>().toEqualTypeOf<{
    readonly retryAfterMs: RetryDelay | undefined;
  }>();
});

describe("the client", () => {
  it.effect(
    "keeps only the group count when the response also asks for a pause",
    () => {
      const server = serve(() =>
        json({}, { "total-results": "0", backoff: "0", "retry-after": "5" }),
      );
      return server.run(
        Effect.gen(function* () {
          const { webApi } = yield* makeClient(ZoteroWebApi, {
            baseUrl: WEB_API_ORIGIN,
          });
          const groups = yield* webApi.groupVersions({
            params: { userID: 5 },
            query: { format: "versions" },
          });
          expect(groups.headers).toEqual({ "total-results": 0 });
        }),
      );
    },
  );

  it.effect(
    "decodes the authorization cooldown before returning a refusal",
    () => {
      const server = serve(
        () =>
          new Response("Too many", {
            status: 429,
            headers: { "retry-after": "0", backoff: "1" },
          }),
      );
      return server.run(
        Effect.gen(function* () {
          const { localWrite } = yield* makeClient(ZoteroLocalApi, {
            baseUrl: localOrigin(23119),
          });
          const failure = yield* Effect.flip(
            localWrite.authorize({
              headers: { "zotero-server-id": "zotlitserver" },
              payload: { appName: "ZotLit" },
            }),
          );
          expect(failure).toMatchObject({ body: { _tag: "TooManyRequests" } });
          expect("headers" in failure && failure.headers).toEqual({
            retryAfterMs: 10_000,
          });
        }),
      );
    },
  );

  it.effect(
    "sends no b3 and no traceparent header, which the CORS preflight of api.zotero.org refuses",
    () => {
      const server = serve(() =>
        json({ userID: 1, username: "u", access: {} }),
      );
      return server
        .run(
          Effect.gen(function* () {
            const client = yield* makeClient(ZoteroWebApi, {
              baseUrl: WEB_API_ORIGIN,
            });
            yield* client.webApi.currentKey({});
          }).pipe(Effect.withSpan("sync")),
        )
        .pipe(
          Effect.map(() => {
            const names = [...server.sent[0]!.headers.keys()];
            expect(names).not.toContain("b3");
            expect(names).not.toContain("traceparent");
            expect(server.sent[0]!.headers.get("zotero-api-version")).toBe("3");
          }),
        );
    },
  );

  it.effect("sends each Web API read as the dataserver routes it", () => {
    const server = serve(({ method, url }) => {
      const { pathname } = new URL(url);
      if (method === "HEAD")
        return new Response(null, {
          status: 200,
          headers: { "zotero-schema-version": "44" },
        });
      if (pathname.endsWith("/settings"))
        return new Response(null, { status: 304 });
      if (pathname.endsWith("/deleted"))
        return new Response("Gone", { status: 409 });
      if (pathname.endsWith("/items/top"))
        return new Response('{"AAAAAAAA":3}', {
          status: 200,
          headers: {
            "content-type": "application/json",
            "last-modified-version": "7",
          },
        });
      return new Response("Too many", {
        status: 429,
        headers: { "retry-after": "5" },
      });
    });
    return server
      .run(
        Effect.gen(function* () {
          const { webApi } = yield* makeClient(ZoteroWebApi, {
            baseUrl: WEB_API_ORIGIN,
          });
          const library = { libraryType: "groups", libraryID: 12 } as const;
          const schema = yield* webApi.itemTypes({});
          const settings = yield* webApi.settings({
            params: { libraryType: "users", libraryID: 5 },
            query: { since: 7 },
            headers: { "if-modified-since-version": 7 },
          });
          const deleted = yield* Effect.flip(
            webApi.deleted({ params: library, query: { since: 3 } }),
          );
          const top = yield* webApi.topItemVersions({
            params: library,
            query: { format: "versions", since: 0, includeTrashed: 1 },
          });
          const chunks = yield* Stream.runCollect(top.body);
          const limited = yield* Effect.flip(
            webApi.items({
              params: library,
              query: {
                itemKey: "AAAAAAAA,BBBBBBBB",
                limit: 2,
                includeTrashed: 1,
              },
            }),
          );
          return {
            schema,
            settings,
            deleted,
            top: top.headers,
            text: new TextDecoder().decode(chunks[0]),
            limited,
          };
        }),
      )
      .pipe(
        Effect.map((results) => {
          expect(
            server.sent.map(({ method, url }) => `${method} ${url}`),
          ).toEqual([
            "HEAD https://api.zotero.org/itemTypes",
            "GET https://api.zotero.org/users/5/settings?since=7",
            "GET https://api.zotero.org/groups/12/deleted?since=3",
            "GET https://api.zotero.org/groups/12/items/top?format=versions&since=0&includeTrashed=1",
            "GET https://api.zotero.org/groups/12/items?itemKey=AAAAAAAA%2CBBBBBBBB&limit=2&includeTrashed=1",
          ]);
          expect(server.sent[1]!.headers.get("if-modified-since-version")).toBe(
            "7",
          );
          expect(results.schema.headers["zotero-schema-version"]).toBe(44);
          expect(results.settings).toBeUndefined();
          expect(results.deleted).toEqual({
            _tag: "DeleteLogExpired",
            text: "Gone",
          });
          expect(results.top["last-modified-version"]).toBe(7);
          expect(results.text).toBe('{"AAAAAAAA":3}');
          expect(results.limited).toEqual({
            _tag: "RateLimited",
            text: "Too many",
          });
        }),
      );
  });

  it.effect(
    "reads the signed address of a file as the text that api.zotero.org answers under application/json, and its refusals",
    () => {
      const server = serve(({ url }) => {
        const { pathname } = new URL(url);
        if (pathname.startsWith("/users/5/"))
          return new Response("https://files.zotero.net/abc/paper.pdf\n", {
            status: 200,
            headers: { "content-type": "application/json", backoff: "5" },
          });
        return new Response(pathname.includes("NOFILE01") ? "" : "Forbidden", {
          status: pathname.includes("NOFILE01") ? 404 : 403,
          headers: { "content-type": "text/plain" },
        });
      });
      return server
        .run(
          Effect.gen(function* () {
            const { webApi } = yield* makeClient(ZoteroWebApi, {
              baseUrl: WEB_API_ORIGIN,
            });
            const address = yield* webApi.fileViewUrl({
              params: {
                libraryType: "users",
                libraryID: 5,
                itemKey: "AAAAAAAA",
              },
            });
            const missing = yield* Effect.flip(
              webApi.fileViewUrl({
                params: {
                  libraryType: "groups",
                  libraryID: 12,
                  itemKey: "NOFILE01",
                },
              }),
            );
            const forbidden = yield* Effect.flip(
              webApi.fileViewUrl({
                params: {
                  libraryType: "groups",
                  libraryID: 12,
                  itemKey: "AAAAAAAA",
                },
              }),
            );
            return { address, missing, forbidden };
          }),
        )
        .pipe(
          Effect.map(({ address, missing, forbidden }) => {
            expect(server.sent.map(({ url }) => url)).toEqual([
              "https://api.zotero.org/users/5/items/AAAAAAAA/file/view/url",
              "https://api.zotero.org/groups/12/items/NOFILE01/file/view/url",
              "https://api.zotero.org/groups/12/items/AAAAAAAA/file/view/url",
            ]);
            expect({ address, missing, forbidden }).toEqual({
              address: "https://files.zotero.net/abc/paper.pdf\n",
              missing: { _tag: "NotFound", text: "" },
              forbidden: { _tag: "Forbidden", text: "Forbidden" },
            });
          }),
        );
    },
  );

  it.effect(
    "sends the Local API and Better BibTeX requests to the port of Zotero",
    () => {
      const server = serve(({ url }) =>
        url.endsWith("json-rpc")
          ? json({ jsonrpc: "2.0", result: { "1:AAAAAAAA": null }, id: 1 })
          : new Response("Not found", {
              status: 404,
              headers: { "content-type": "text/plain" },
            }),
      );
      return server
        .run(
          Effect.gen(function* () {
            const client = yield* makeClient(ZoteroLocalApi, {
              baseUrl: localOrigin(23119),
            });
            const missing = yield* Effect.flip(
              client.localRead.item({
                params: {
                  libraryType: "users",
                  libraryID: 0,
                  itemKey: "AAAAAAAA",
                },
                headers: { "zotero-server-id": "zotlitserver" },
              }),
            );
            const keys = yield* client.betterBibtex.citationKey({
              payload: {
                jsonrpc: "2.0",
                method: "item.citationkey",
                params: [["1:AAAAAAAA"]],
                id: 1,
              },
            });
            return { missing, keys };
          }),
        )
        .pipe(
          Effect.map((results) => {
            expect(server.sent.map(({ url }) => url)).toEqual([
              "http://127.0.0.1:23119/api/users/0/items/AAAAAAAA",
              "http://127.0.0.1:23119/better-bibtex/json-rpc",
            ]);
            expect(server.sent[0]!.headers.get("zotero-server-id")).toBe(
              "zotlitserver",
            );
            expect(results.missing).toEqual({
              _tag: "NotFound",
              text: "Not found",
            });
            expect(results.keys).toEqual({
              jsonrpc: "2.0",
              result: { "1:AAAAAAAA": null },
              id: 1,
            });
          }),
        );
    },
  );

  it.effect(
    "sends each field of a Geometry Edit in the PATCH, so a moved annotation reaches Zotero",
    () => {
      const server = serve(
        () =>
          new Response(null, {
            status: 204,
            headers: { "last-modified-version": "9" },
          }),
      );
      const patch = {
        version: 8,
        annotationPosition: '{"pageIndex":0,"rects":[[1,2,3,4]]}',
        annotationSortIndex: "00000|000040|00100",
        annotationText: "moved",
      };
      return server
        .run(
          Effect.gen(function* () {
            const client = yield* makeClient(ZoteroLocalApi, {
              baseUrl: localOrigin(23119),
            });
            return yield* client.localWrite.updateItem({
              params: {
                libraryType: "users",
                libraryID: 0,
                itemKey: "AAAAAAAA",
              },
              headers: { "zotero-server-id": "zotlitserver" },
              payload: patch,
            });
          }),
        )
        .pipe(
          Effect.map((written) => {
            expect(server.sent[0]!.method).toBe("PATCH");
            expect(JSON.parse(server.sent[0]!.body)).toEqual(patch);
            expect(written.headers["last-modified-version"]).toBe(9);
          }),
        );
    },
  );

  it.effect(
    "sends annotationType first in a created annotation, because Zotero applies the fields in key order",
    () => {
      const server = serve(
        () =>
          new Response(
            JSON.stringify({ successful: {}, success: {}, failed: {} }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "last-modified-version": "9",
              },
            },
          ),
      );
      return server
        .run(
          Effect.gen(function* () {
            const client = yield* makeClient(ZoteroLocalApi, {
              baseUrl: localOrigin(23119),
            });
            return yield* client.localWrite.createItems({
              params: { libraryType: "users", libraryID: 0 },
              headers: {
                "zotero-server-id": "zotlitserver",
                "zotero-write-token": "0123456789abcdef",
              },
              payload: [
                {
                  itemType: "annotation",
                  parentItem: "AAAAAAAA",
                  annotationText: "quoted",
                  annotationType: "highlight",
                  annotationComment: "",
                  annotationColor: "#ffd400",
                  annotationPageLabel: "1",
                  annotationSortIndex: "00000|000040|00100",
                  annotationPosition: '{"pageIndex":0,"rects":[[1,2,3,4]]}',
                },
              ],
            });
          }),
        )
        .pipe(
          Effect.map(() => {
            const [created] = JSON.parse(server.sent[0]!.body) as Record<
              string,
              unknown
            >[];
            expect(Object.keys(created!)[0]).toBe("annotationType");
          }),
        );
    },
  );
});
