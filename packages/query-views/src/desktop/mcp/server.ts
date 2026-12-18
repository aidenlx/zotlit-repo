import type { QueryRuns } from "#desktop/item-query/cli.ts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { Redacted } from "effect";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse as Response,
} from "effect/http";
import { createServer } from "node:http";

import { authorized } from "./credentials.ts";
import { queryTools } from "./tools.ts";

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const protocol = McpProtocol.v2026_07_28;
const current = protocol.protocolVersion;
const legacy = ["2025-11-25", "2025-06-18"];
const versionKey = "io.modelcontextprotocol/protocolVersion";
const serverInfo = { name: "zotlit-local", version: "1.0.0" };
const instructions =
  "Read zotlit_query_guide before querying the local Zotero library. Only inline reads are available.";

function loopback(origin: string) {
  const url = URL.parse(origin);
  return (
    url?.origin === origin &&
    ["http:", "https:"].includes(url.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

function admission(port: number, token: Redacted.Redacted<string>) {
  return HttpRouter.middleware()((next) =>
    Effect.gen(function* () {
      const req = yield* HttpServerRequest.HttpServerRequest;
      const { host, origin } = req.headers;
      if (
        (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) ||
        (origin !== undefined && !loopback(origin))
      )
        return Response.empty({ status: 403 });
      if (!authorized(req.headers, token))
        return Response.empty({
          status: 401,
          headers: { "www-authenticate": "Bearer" },
        });
      if (req.method !== "POST") return Response.empty({ status: 405 });
      const body: unknown = yield* req.json.pipe(
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.mebibytes(1),
        ),
        Effect.orElseSucceed(() => null),
      );
      if (
        !isObject(body) ||
        body.jsonrpc !== "2.0" ||
        typeof body.method !== "string"
      )
        return Response.empty({ status: 400 });
      const { id, method } = body;
      const params = isObject(body.params) ? body.params : {};
      const meta = isObject(params._meta) ? params._meta : {};
      const version = req.headers["mcp-protocol-version"];
      const modern = version === current || Object.hasOwn(meta, versionKey);
      const fail = (code: number, message: string, status = 400) =>
        Response.jsonUnsafe(
          { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
          { status },
        );
      const reply = (result: unknown) =>
        Response.jsonUnsafe({ jsonrpc: "2.0", id, result });
      if (
        version !== undefined &&
        version !== current &&
        !legacy.includes(version)
      )
        return fail(-32602, "Unsupported protocol version");
      if (method === "initialize" && modern)
        return fail(-32601, "Use server/discover", 404);
      let forwarded = body;
      const headers = new Headers({
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      });
      if (!modern) {
        if (id === undefined) return Response.empty({ status: 202 });
        if (method === "initialize") {
          const asked = params.protocolVersion;
          if (typeof asked !== "string")
            return fail(-32602, "Expected protocolVersion");
          return reply({
            protocolVersion: legacy.includes(asked) ? asked : legacy[0],
            serverInfo,
            instructions,
            capabilities: { tools: { listChanged: false } },
          });
        }
        if (method === "ping") return reply({});
        if (method !== "tools/list" && method !== "tools/call")
          return fail(-32601, "Method not found", 200);
        if (method === "tools/call") {
          if (typeof params.name !== "string" || !/^\w+$/.test(params.name))
            return fail(-32602, "Invalid tool name");
          headers.set("mcp-name", params.name);
        }
        headers.set("mcp-method", method);
        headers.set("mcp-protocol-version", current);
        forwarded = {
          ...body,
          params: {
            ...params,
            _meta: {
              ...meta,
              [versionKey]: current,
              "io.modelcontextprotocol/clientInfo": {
                name: "legacy",
                version: version ?? "2025-06-18",
              },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        };
      } else {
        for (const [key, value] of Object.entries(req.headers))
          if (key.startsWith("mcp-")) headers.set(key, value);
      }
      // Forward only protocol headers after checking the original authority and credentials.
      const encoded = Schema.encodeUnknownOption(
        Schema.fromJsonString(Schema.Unknown),
      )(forwarded);
      if (encoded._tag === "None") return fail(-32600, "Invalid request");
      const request = new Request(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers,
        body: encoded.value,
      });
      return yield* Effect.provideService(
        next,
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      );
    }),
  ).layer;
}

export function localServer(
  port: number,
  token: Redacted.Redacted<string>,
  runs: Pick<QueryRuns, "query" | "values" | "schema">,
) {
  const routes = McpServer.layerHttpRequestScoped({
    ...serverInfo,
    instructions,
    protocols: [protocol],
    path: "/mcp",
    registrations: queryTools(runs),
  }).pipe(Layer.provide(admission(port, token)));
  return Layer.effectDiscard(
    Effect.gen(function* () {
      const server = createServer();
      yield* Layer.build(
        HttpRouter.serve(routes, {
          disableLogger: true,
          disableListenLog: true,
        }).pipe(
          Layer.provide(
            NodeHttpServer.layerServer(() => server, {
              host: "127.0.0.1",
              port,
              disablePreemptiveShutdown: true,
            }),
          ),
        ),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => server.closeAllConnections()),
      );
    }),
  );
}
