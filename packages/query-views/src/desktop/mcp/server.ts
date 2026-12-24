import type { QueryRuns } from "#desktop/item-query/cli.ts";
import type { QueryCliCommand } from "#worker/item-query/contract.ts";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { Redacted } from "effect";
import { Effect, Layer, Option, Schema } from "effect";
import {
  Headers,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { createServer } from "node:http";

import type { ToolHandlers, ToolName } from "@zotlit/cloud-contract/mcp";
import { mcpServer, serverInstructions } from "@zotlit/cloud-contract/mcp";
import type { CliCommandHandler } from "@zotlit/obsidian-kit/cli-command.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";

import { authorized } from "./credentials.ts";

import { guideHandler } from "#desktop/item-query/cli.ts";
import { MCP_PATH, mcpUrl } from "#obsidian/item-query/mcp-settings.ts";
import {
  diagnostic,
  failure,
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
} from "#worker/item-query/contract.ts";

const extraTools = ["zotlit_read"] as const;
type ExtraTool = (typeof extraTools)[number];

const { layer: mcpLayer, mcpStepOf } = mcpServer({
  name: "ZotLit",
  instructions: serverInstructions(
    "ZotLit searches the Zotero library on this computer with ZotLit Query.",
    "library-scope",
    extraTools,
  ),
  wordSearch: "index",
  defaultLibrary: "library-scope",
  extraTools,
});

type ToolRun = (params: CliInput) => Effect.Effect<string>;

type ToolRuns = Pick<QueryRuns, "query" | "values" | "schema"> & {
  readonly readPdf: ToolRun;
};

const failureOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ ok: Schema.Literal(false) })),
);

const queryTool =
  (command: QueryCliCommand, run: CliCommandHandler): ToolRun =>
  (params) =>
    run(params).pipe(
      Effect.orElseSucceed(() =>
        failure(command, diagnostic("database-error")),
      ),
    );

function toolHandlers(runs: ToolRuns): ToolHandlers<never, ExtraTool> {
  const tools: Record<ToolName<ExtraTool>, ToolRun> = {
    zotlit_query: queryTool(QUERY_COMMAND, (params) => runs.query(params)),
    zotlit_query_values: queryTool(QUERY_VALUES_COMMAND, (params) =>
      runs.values(params),
    ),
    zotlit_query_schema: queryTool(QUERY_SCHEMA_COMMAND, (params) =>
      runs.schema(params),
    ),
    zotlit_query_guide: queryTool(QUERY_GUIDE_COMMAND, guideHandler),
    zotlit_read: runs.readPdf,
  };
  return {
    call: (name, args) =>
      tools[name](cliInput(args)).pipe(
        Effect.map((text) => ({
          isError: Option.isSome(failureOf(text)),
          texts: [text],
        })),
      ),
  };
}

function isLoopbackOrigin(origin: string): boolean {
  const url = URL.parse(origin);
  return (
    url !== null && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}

const admission = (port: number, token: () => Redacted.Redacted<string>) =>
  HttpRouter.middleware((app) =>
    Effect.gen(function* () {
      const incoming = yield* HttpServerRequest.HttpServerRequest;
      const { host, origin } = incoming.headers;
      if (
        (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) ||
        (origin !== undefined && !isLoopbackOrigin(origin))
      )
        return HttpServerResponse.empty({ status: 403 });
      if (!authorized(incoming.headers, token()))
        return HttpServerResponse.empty({
          status: 401,
          headers: { "www-authenticate": "Bearer" },
        });
      // The MCP layer of Effect refuses each Origin that is not in a fixed list.
      const request = incoming.modify({
        headers: Headers.remove(incoming.headers, "origin"),
      });
      if (request.method !== "POST")
        return HttpServerResponse.empty({ status: 405 });
      const body = yield* Effect.option(request.json);
      const step = mcpStepOf(request, body, {
        endpoint: mcpUrl(port),
      });
      if (step._tag === "Answer") return step.response;
      return yield* Effect.provideService(
        app,
        HttpServerRequest.HttpServerRequest,
        step.request,
      );
    }),
  ).layer;

export function localServer({
  port,
  token,
  runs,
}: {
  readonly port: number;
  readonly token: () => Redacted.Redacted<string>;
  readonly runs: ToolRuns;
}) {
  const routes = mcpLayer(MCP_PATH, toolHandlers(runs)).pipe(
    Layer.provide(admission(port, token)),
  );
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
