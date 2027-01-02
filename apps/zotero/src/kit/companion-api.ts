import { Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiMiddleware } from "effect/http-api";

import {
  CLIENT_VERSION_HEADER,
  ClientUpdateRequired,
  ClientVersion,
  InvalidRequest,
  RequestProblems,
  Unauthorized,
} from "@zotlit/cloud-contract";
import {
  CompanionApi,
  CompanionAuth,
  meetsMinimumVersion,
} from "@zotlit/protocol";

import { layerFileDownload } from "#files/download.ts";
import { layerPaperDetailsRequests } from "#files/paper-details.ts";
import { layerZoteroLog } from "#kit/log.ts";
import { PaperDetails } from "#kit/paper-details.ts";
import { ZoteroPrefs } from "#kit/prefs.ts";
import { StoredFiles } from "#kit/stored-files.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

interface ZoteroRequest {
  readonly method?: string;
  readonly pathname?: string;
  readonly searchParams?: { toString(): string };
  readonly headers: Record<string, string | undefined>;
  readonly data?: unknown;
}

type ZoteroAnswer = number | [number, Record<string, string>, string];

function requestInfo(path: string, request: ZoteroRequest) {
  const method = (request.method ?? "POST").toUpperCase();
  const headers: Record<string, string> = {};
  for (const key of Object.keys(request.headers)) {
    const value = request.headers[key];
    if (typeof value === "string") headers[key.toLowerCase()] = value;
  }
  const data = request.data;
  let body: string | undefined;
  if (method !== "GET" && method !== "HEAD") {
    body =
      data === undefined || data === null
        ? ""
        : typeof data === "string"
          ? data
          : JSON.stringify(data);
    headers["content-length"] = String(
      new TextEncoder().encode(body).byteLength,
    );
    headers["content-type"] ??= "application/json";
  }
  const host = headers.host ?? "127.0.0.1";
  const pathname = request.pathname ?? path;
  const query = request.searchParams?.toString() ?? "";
  const url = `http://${host}${pathname}${query ? `?${query}` : ""}`;
  return { method, headers, body, url };
}

function responseParts(
  status: number,
  headers: Record<string, string>,
  text: string,
): ZoteroAnswer {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name.toLowerCase()] = value;
  }
  return [status, result, text];
}

const authLayer = (token: Redacted.Redacted<string>) =>
  Layer.succeed(CompanionAuth)(
    CompanionAuth.of({
      bearer: Effect.fnUntraced(function* (next, { credential }) {
        if (Redacted.value(credential) !== Redacted.value(token))
          return yield* Unauthorized.make({});
        return yield* next;
      }),
    }),
  );

const versionLayer = (minimumVersion: string) =>
  Layer.succeed(ClientVersion)(
    ClientVersion.of(
      Effect.fnUntraced(function* (httpEffect) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (
          !meetsMinimumVersion(
            request.headers[CLIENT_VERSION_HEADER],
            minimumVersion,
          )
        )
          return yield* ClientUpdateRequired.make({
            minimum_version: minimumVersion,
          });
        return yield* httpEffect;
      }),
    ),
  );

const problemsLayer = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestProblems,
  () => Effect.fail(InvalidRequest.make({})),
);

const endpointClass = (
  path: string,
  handler: (request: Request) => Promise<Response>,
) =>
  class {
    readonly supportedMethods = ["POST"];
    readonly supportedDataTypes = ["application/json"];

    async init(request: ZoteroRequest): Promise<ZoteroAnswer> {
      const info = requestInfo(path, request);
      const headers = new Headers();
      for (const [name, value] of Object.entries(info.headers))
        headers.set(name, value);
      const webRequest = new Request(info.url, {
        method: info.method,
        headers,
        ...(info.body === undefined ? {} : { body: info.body }),
      });
      const response = await handler(webRequest);
      const text = await response.text();
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        responseHeaders[name] = value;
      });
      return responseParts(response.status, responseHeaders, text);
    }
  };

export const layerCompanionApi = (minimumClientVersion: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const prefs = yield* ZoteroPrefs;
      const details = yield* PaperDetails;
      const files = yield* StoredFiles;
      const wal = yield* WalCheckpoint;
      const token = yield* prefs.companionToken;

      const implemented = Layer.mergeAll(
        layerPaperDetailsRequests,
        layerFileDownload,
      ).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            authLayer(token),
            versionLayer(minimumClientVersion),
            problemsLayer,
          ),
        ),
      );
      const appLayer = HttpApiBuilder.layer(CompanionApi).pipe(
        Layer.provide(implemented),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(PaperDetails, details),
            Layer.succeed(StoredFiles, files),
            Layer.succeed(WalCheckpoint, wal),
            HttpServer.layerServices,
            layerZoteroLog,
          ),
        ),
      );
      const web = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(appLayer, {
            disableLogger: true,
            middleware: (effect) => effect,
          }),
        ),
        (web) => Effect.promise(() => web.dispose()),
      );
      yield* Effect.promise(() => web.ready());

      const paths: string[] = [];
      HttpApi.reflect(CompanionApi, {
        onGroup() {},
        onEndpoint({ endpoint }) {
          paths.push(endpoint.path);
        },
      });

      const endpoints = Zotero.Server.Endpoints as Record<string, unknown>;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          for (const path of paths)
            endpoints[path] = endpointClass(path, web.handler);
          return paths;
        }),
        (registered) =>
          Effect.sync(() => {
            for (const path of registered) delete endpoints[path];
          }),
      );
    }),
  );
