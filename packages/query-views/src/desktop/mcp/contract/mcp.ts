// Copied from packages/contract/src of ZotLit Cloud at 3c1518d3 (MIT). Import
// @zotlit/cloud-contract/mcp and delete this folder when the package exports it.
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { Base64 } from "effect/encoding";
import {
  HttpBody,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import type { McpHost, ToolHandlers } from "./mcp-tools.ts";
import { toolsOf, toolSource } from "./mcp-tools.ts";

export { CLI_ONLY, serverInstructions } from "./mcp-tools.ts";
export type {
  McpHost,
  ToolAnswer,
  ToolHandlers,
  ToolName,
} from "./mcp-tools.ts";

const PROTOCOL = McpProtocol.v2026_07_28;

export const rpcError = (
  status: number,
  error: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  },
  {
    id,
    headers,
  }: {
    readonly id?: string | number | undefined;
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
) =>
  HttpServerResponse.jsonUnsafe(
    { jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error },
    { status, ...(headers === undefined ? {} : { headers }) },
  );

const LEGACY_PROTOCOLS = ["2025-11-25", "2025-06-18"] as const;
const OLDEST_PROTOCOL = LEGACY_PROTOCOLS[LEGACY_PROTOCOLS.length - 1];
export const SUPPORTED_PROTOCOLS = [
  PROTOCOL.protocolVersion,
  ...LEGACY_PROTOCOLS,
];
const isLegacyProtocol = (version: string) =>
  LEGACY_PROTOCOLS.some((legacy) => legacy === version);

interface Server {
  readonly serverInfo: { readonly name: string; readonly version: string };
  readonly instructions: string;
}

const unsupportedVersion = (
  requested: string,
  id: string | number | undefined,
) =>
  rpcError(
    400,
    {
      code: McpSchema.UNSUPPORTED_PROTOCOL_VERSION_ERROR_CODE,
      message: `Unsupported protocol version '${requested}'; supported versions: ${SUPPORTED_PROTOCOLS.join(", ")}.`,
      data: { supported: SUPPORTED_PROTOCOLS, requested },
    },
    { id },
  );

const PROTOCOL_VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

const RpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Finite])),
  method: Schema.String,
  params: Schema.optionalKey(
    Schema.Union([
      Schema.Record(Schema.String, Schema.Unknown),
      Schema.Array(Schema.Unknown),
    ]),
  ),
});
type RpcRequest = typeof RpcRequest.Type;
const rpcRequestOf = Schema.decodeUnknownOption(RpcRequest);

const paramsOf = (request: RpcRequest): Readonly<Record<string, unknown>> =>
  Predicate.isObject(request.params) ? request.params : {};

const metaOf = (request: RpcRequest) => {
  const meta = paramsOf(request)["_meta"];
  return Predicate.isObject(meta) ? meta : {};
};

const isModernRequest = (request: RpcRequest) =>
  Object.hasOwn(metaOf(request), PROTOCOL_VERSION_KEY);

const rpcResult = (id: string | number, result: object) =>
  HttpServerResponse.jsonUnsafe({ jsonrpc: "2.0", id, result });

type Step =
  | {
      readonly _tag: "Answer";
      readonly response: HttpServerResponse.HttpServerResponse;
    }
  | {
      readonly _tag: "Serve";
      readonly request: HttpServerRequest.HttpServerRequest;
    };

const answer = (response: HttpServerResponse.HttpServerResponse): Step => ({
  _tag: "Answer",
  response,
});

const serve = (request: HttpServerRequest.HttpServerRequest): Step => ({
  _tag: "Serve",
  request,
});

const legacyRefusals = {
  NotJson: {
    status: 400,
    code: McpSchema.PARSE_ERROR_CODE,
    message: "Parse error: the request body is not JSON.",
  },
  NotARequest: {
    status: 400,
    code: McpSchema.INVALID_REQUEST_ERROR_CODE,
    message:
      "Invalid request: the body is not a JSON-RPC 2.0 request or notification.",
  },
  NoProtocolVersion: {
    status: 200,
    code: McpSchema.INVALID_PARAMS_ERROR_CODE,
    message: "Invalid params: initialize needs params.protocolVersion as text.",
  },
  NoToolName: {
    status: 200,
    code: McpSchema.INVALID_PARAMS_ERROR_CODE,
    message: "Invalid params: tools/call needs params.name as text.",
  },
} as const;

const legacyRefusal = (
  refusal: keyof typeof legacyRefusals,
  id?: string | number,
) => {
  const { status, code, message } = legacyRefusals[refusal];
  return answer(rpcError(status, { code, message }, { id }));
};

const BASE64_PREFIX = "=?base64?";
const BASE64_SUFFIX = "?=";

const nameHeaderOf = (name: string) =>
  /^[\x20-\x7e]*$/u.test(name) &&
  name.trim() === name &&
  !(name.startsWith(BASE64_PREFIX) && name.endsWith(BASE64_SUFFIX))
    ? name
    : `${BASE64_PREFIX}${Base64.encode(name)}${BASE64_SUFFIX}`;

const modernRequestOf = (
  request: HttpServerRequest.HttpServerRequest,
  rpc: RpcRequest,
  endpoint: string,
) => {
  const { "content-length": _length, ...headers } = request.headers;
  const params = paramsOf(rpc);
  const name = params["name"];
  return HttpServerRequest.fromWeb(
    new Request(new URL(request.originalUrl, endpoint), {
      method: "POST",
      headers: {
        ...headers,
        "mcp-protocol-version": PROTOCOL.protocolVersion,
        "mcp-method": rpc.method,
        ...(typeof name === "string" ? { "mcp-name": nameHeaderOf(name) } : {}),
      },
      body: JSON.stringify({
        ...rpc,
        params: {
          ...params,
          _meta: {
            ...metaOf(rpc),
            [PROTOCOL_VERSION_KEY]: PROTOCOL.protocolVersion,
            "io.modelcontextprotocol/clientInfo": {
              name: "client of an older MCP version",
              version:
                request.headers["mcp-protocol-version"] ?? OLDEST_PROTOCOL,
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
};

const legacyStepOf = (
  request: HttpServerRequest.HttpServerRequest,
  rpc: RpcRequest,
  { endpoint, server }: { readonly endpoint: string; readonly server: Server },
): Step => {
  const { id, method } = rpc;
  const params = paramsOf(rpc);
  if (id === undefined)
    return answer(HttpServerResponse.empty({ status: 202 }));
  switch (method) {
    case "initialize": {
      const asked = params["protocolVersion"];
      if (typeof asked !== "string")
        return legacyRefusal("NoProtocolVersion", id);
      return answer(
        rpcResult(id, {
          protocolVersion: isLegacyProtocol(asked)
            ? asked
            : LEGACY_PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          ...server,
        }),
      );
    }
    case "ping":
      return answer(rpcResult(id, {}));
    case "tools/list":
      return serve(modernRequestOf(request, rpc, endpoint));
    case "tools/call": {
      const name = params["name"];
      if (typeof name !== "string") return legacyRefusal("NoToolName", id);
      return serve(modernRequestOf(request, rpc, endpoint));
    }
    default:
      return answer(
        rpcError(
          200,
          {
            code: McpSchema.METHOD_NOT_FOUND_ERROR_CODE,
            message: `Method not found: ${method}`,
          },
          { id },
        ),
      );
  }
};

const modernInitialize = (id: string | number | undefined) =>
  rpcError(
    404,
    {
      code: McpSchema.METHOD_NOT_FOUND_ERROR_CODE,
      message: `Method not found: initialize belongs to the MCP versions before ${PROTOCOL.protocolVersion}. A ${PROTOCOL.protocolVersion} client sends no initialize: it sends each request, such as server/discover or tools/list, with the protocol version in the header MCP-Protocol-Version and in params._meta.`,
    },
    { id },
  );

// The JSON-RPC answers of effect/ai to a request whose id it could not read
// have "id": null; MCP 2026-07-28 leaves the id out.
const withoutNullId = (response: HttpServerResponse.HttpServerResponse) => {
  const { body } = response;
  if (body._tag !== "Uint8Array" || body.body.byteLength > 4096)
    return response;
  const parsed = Schema.decodeOption(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
  )(new TextDecoder().decode(body.body));
  if (Option.isNone(parsed) || parsed.value.id !== null) return response;
  const { id: _id, ...rest } = parsed.value;
  return HttpServerResponse.setBody(
    response,
    HttpBody.jsonUnsafe(rest, body.contentType),
  );
};

const stepFor =
  (server: Server) =>
  (
    request: HttpServerRequest.HttpServerRequest,
    body: Option.Option<unknown>,
    {
      endpoint,
      onMethod,
    }: {
      readonly endpoint: string;
      readonly onMethod?: (method: string) => void;
    },
  ): Step => {
    const rpc = Option.flatMap(body, (value) => rpcRequestOf(value));
    if (Option.isSome(rpc)) onMethod?.(rpc.value.method);
    const headerVersion = request.headers["mcp-protocol-version"];
    if (
      headerVersion !== undefined &&
      headerVersion !== PROTOCOL.protocolVersion &&
      !isLegacyProtocol(headerVersion)
    )
      return answer(
        unsupportedVersion(headerVersion, Option.getOrUndefined(rpc)?.id),
      );
    if (
      headerVersion === PROTOCOL.protocolVersion ||
      Option.exists(rpc, (value) => isModernRequest(value))
    )
      return Option.exists(rpc, ({ method }) => method === "initialize")
        ? answer(modernInitialize(Option.getOrUndefined(rpc)?.id))
        : serve(request);
    if (Option.isNone(body)) return legacyRefusal("NotJson");
    if (Array.isArray(body.value))
      return answer(
        rpcError(400, {
          code: McpSchema.INVALID_REQUEST_ERROR_CODE,
          message: `Invalid request: ${server.serverInfo.name} takes no batch. Send each JSON-RPC message in its own POST request.`,
        }),
      );
    if (Option.isNone(rpc)) return legacyRefusal("NotARequest");
    return legacyStepOf(request, rpc.value, { endpoint, server });
  };

export const mcpServer = ({ name, instructions, wordSearch }: McpHost) => {
  const serverInfo = { name, version: "1.0.0" };
  const tools = toolsOf(wordSearch);
  const layer = <R>(
    path: HttpRouter.PathInput,
    handlers: ToolHandlers<R>,
    allowedOrigins?: readonly string[],
  ) =>
    McpServer.layerHttpRequestScoped({
      ...serverInfo,
      instructions,
      path,
      allowedOrigins,
      protocols: [PROTOCOL],
      registrations: toolSource(tools, handlers),
    }).pipe(
      Layer.provide(
        HttpRouter.middleware((app) =>
          Effect.map(app, (response) => withoutNullId(response)),
        ).layer,
      ),
    );
  return { tools, layer, mcpStepOf: stepFor({ serverInfo, instructions }) };
};
