import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Effect, Layer, Option, Scope } from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import * as http from "node:http";
import * as https from "node:https";
import * as tls from "node:tls";

import { FileTransfer } from "@zotlit/plugin-kernel/file-transfer.ts";
import { webResponse } from "@zotlit/plugin-kernel/worker/web-response.ts";

import type { ProxyChoice } from "./proxy.ts";

export interface NodeHttpClientPorts {
  readonly proxy: Effect.Effect<ProxyChoice>;
  /** The proxies that the system gives for a URL, in the words of a PAC file. */
  readonly resolveProxy: (url: string) => Promise<string>;
  readonly requestUrl: HttpClient.HttpClient;
}

type Way =
  | { readonly by: "node"; readonly proxy: string | null }
  | { readonly by: "requestUrl" };

const DIRECT: Way = { by: "node", proxy: null };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Node speaks to one HTTP or HTTPS proxy. A SOCKS proxy, and a list that names
 * the next proxy to try, need the network stack of Electron.
 */
function wayOfSystem(answer: string): Way {
  const [scheme, host, ...more] = answer.split(/[\s;]+/);
  if (more.length > 0) return { by: "requestUrl" };
  switch (scheme) {
    case "DIRECT":
      return DIRECT;
    case "PROXY":
      return { by: "node", proxy: `http://${host}` };
    case "HTTPS":
      return { by: "node", proxy: `https://${host}` };
    default:
      return { by: "requestUrl" };
  }
}

const wayOf = Effect.fnUntraced(function* (
  { proxy, resolveProxy }: NodeHttpClientPorts,
  request: HttpClientRequest.HttpClientRequest,
) {
  const url = Option.getOrUndefined(HttpClientRequest.toUrl(request));
  if (!url || LOOPBACK.has(url.hostname)) return DIRECT;
  const choice = yield* proxy;
  if (choice === "none") return DIRECT;
  if (choice !== "system")
    return { by: "node", proxy: choice.origin } satisfies Way;
  const answer = yield* Effect.tryPromise({
    try: () => resolveProxy(url.href),
    catch: (cause) =>
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, cause }),
      }),
  });
  return wayOfSystem(answer);
});

const agentsThrough = (proxy: string | null) =>
  Effect.gen(function* () {
    const options = {
      keepAlive: true,
      ...(proxy !== null && {
        proxyEnv: { http_proxy: proxy, https_proxy: proxy },
      }),
    };
    let plain: http.Agent | undefined;
    let secure: https.Agent | undefined;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        plain?.destroy();
        secure?.destroy();
      }),
    );
    return {
      get http() {
        return (plain ??= new http.Agent(options));
      },
      get https() {
        return (secure ??= new https.Agent({
          ...options,
          ca: [
            ...tls.getCACertificates("default"),
            ...tls.getCACertificates("system"),
          ],
        }));
      },
    };
  });

const unpacked = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const {
    "content-encoding": encoding,
    "content-length": _length,
    ...headers
  } = response.headers;
  if (encoding !== "gzip") return response;
  const { request } = response;
  const packed = yield* response.arrayBuffer;
  const body = yield* Effect.tryPromise({
    try: () =>
      new Response(
        new Blob([packed])
          .stream()
          .pipeThrough(new DecompressionStream("gzip")),
      ).arrayBuffer(),
    catch: (cause) =>
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.DecodeError({ request, response, cause }),
      }),
  });
  return HttpClientResponse.fromWeb(
    request,
    webResponse(response.status, headers, body),
  );
});

/**
 * The local Zotero closes a connection that it identifies as browser traffic,
 * and it rejects chunked framing: give each request body a known byte length.
 */
export const layerNodeHttpClient = (
  ports: NodeHttpClientPorts,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const clients = new Map<string | null, HttpClient.HttpClient>();
      const clientThrough = Effect.fnUntraced(function* (proxy: string | null) {
        const open = clients.get(proxy);
        if (open) return open;
        const agents = yield* Scope.provide(agentsThrough(proxy), scope);
        const client = yield* Effect.provideService(
          NodeHttpClient.makeNodeHttp,
          NodeHttpClient.HttpAgent,
          agents,
        );
        clients.set(proxy, client);
        return client;
      });
      const send = Effect.fnUntraced(function* (
        request: HttpClientRequest.HttpClientRequest,
      ) {
        const way = yield* wayOf(ports, request);
        const transfer = yield* FileTransfer;
        if (transfer?.kind === "probe") transfer.route(way.by === "node");
        if (way.by === "requestUrl" && transfer?.kind === "stream")
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description: "This proxy requires a buffered download",
            }),
          });
        if (way.by === "requestUrl")
          return yield* ports.requestUrl.execute(request);
        const client = yield* clientThrough(way.proxy);
        const response = yield* client.execute(
          HttpClientRequest.setHeader(
            request,
            "accept-encoding",
            transfer ? "identity" : "gzip",
          ),
        );
        if (transfer) return response;
        return yield* unpacked(response);
      });
      return HttpClient.followRedirects(
        HttpClient.makeWith(
          (request: Effect.Effect<HttpClientRequest.HttpClientRequest>) =>
            Effect.flatMap(request, (ready) => send(ready)),
          (request) => Effect.succeed(request),
        ),
      );
    }),
  );
