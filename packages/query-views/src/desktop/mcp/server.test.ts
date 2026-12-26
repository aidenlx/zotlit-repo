import { it } from "@effect/vitest";
import {
  Context,
  Effect,
  Equal,
  Exit,
  Layer,
  Redacted,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { Agent, createServer, request } from "node:http";
import type { App, SecretStorage } from "obsidian";
import { expect } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { localServer } from "./server.ts";
import type { LocalMcpState } from "./service.ts";
import { layerLocalMcp, LocalMcp } from "./service.ts";

import { searchService } from "#__fixtures__/item-query/search-cli.ts";
import { openSearchDatabase } from "#__fixtures__/item-query/search-scenario.ts";
import { layerPdfScenario, pdfReadOf } from "#__fixtures__/pdf-read.ts";
import { mcpUrl } from "#obsidian/item-query/mcp-settings.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

const CURRENT = "2026-07-28";
const TOOLS = [
  "zotlit_query",
  "zotlit_query_values",
  "zotlit_query_schema",
  "zotlit_query_guide",
  "zotlit_read",
];

type Headers = Record<string, string | undefined>;

async function heldPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Expected TCP");
  return {
    port: address.port,
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  };
}

async function freePort() {
  await using held = await heldPort();
  return held.port;
}

function client(port: number, agent?: Agent) {
  return (method: string, params: object = {}, headers: Headers = {}) =>
    Effect.promise(
      () =>
        new Promise<{ status: number | undefined; body: unknown }>(
          (resolve, reject) => {
            const sent = Object.entries({
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: "Bearer secret",
              ...headers,
            }).filter(
              (header): header is [string, string] => header[1] !== undefined,
            );
            const req = request(
              {
                hostname: "127.0.0.1",
                port,
                path: "/mcp",
                method: "POST",
                agent,
                headers: Object.fromEntries(sent),
              },
              (res) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => {
                  text += chunk;
                });
                res.on("end", () => {
                  const body: unknown =
                    text === "" ? undefined : JSON.parse(text);
                  resolve({ status: res.statusCode, body });
                });
              },
            );
            req.on("error", reject);
            req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
          },
        ),
    );
}

const fixture = Effect.gen(function* () {
  const port = yield* Effect.promise(() => freePort());
  const db = yield* Effect.acquireDisposable(Effect.sync(openSearchDatabase));
  const queries = yield* searchService(db.db, {
    pages: [
      {
        key: "PDF2LIVE",
        pageIndex: 3,
        pageLabel: "705",
        text: "Gephi draws large networks.",
      },
    ],
  });
  const runs = { ...queries, readPdf: yield* pdfReadOf() };
  return { port, runs, token: () => Redacted.make("secret") };
});

it.effect("answers only a loopback request that has the current token", () =>
  Effect.gen(function* () {
    let current = "secret";
    const options = yield* fixture;
    yield* Layer.build(
      localServer({ ...options, token: () => Redacted.make(current) }),
    );
    const post = client(options.port);
    const statuses = (requests: readonly Headers[]) =>
      Effect.forEach(
        requests,
        (headers) =>
          Effect.map(post("ping", {}, headers), ({ status }) => status),
        { concurrency: 1 },
      );

    const accepted = yield* statuses([
      {},
      { origin: "http://localhost:1234" },
      { host: `localhost:${options.port}` },
    ]);
    expect(accepted).toEqual([200, 200, 200]);
    const unauthorized = yield* statuses([
      { authorization: undefined },
      { authorization: "Bearer wrong!" },
    ]);
    expect(unauthorized).toEqual([401, 401]);
    const refused = yield* statuses([
      { origin: "https://example.org" },
      { origin: "null" },
      { host: "example.org" },
      { host: `example.org:${options.port}` },
    ]);
    expect(refused).toEqual([403, 403, 403, 403]);

    current = "renewed";
    const renewed = yield* statuses([{}, { authorization: "Bearer renewed" }]);
    expect(renewed).toEqual([401, 200]);
  }),
);

it.effect("runs the read-only tools for current and older clients", () =>
  Effect.gen(function* () {
    const options = yield* fixture;
    yield* Layer.build(localServer(options));
    const post = client(options.port);
    const older = (method: string, params?: object) =>
      post(method, params, { origin: "http://localhost:1234" });
    const modern = (method: string, params: object = {}, name?: string) =>
      post(
        method,
        {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": CURRENT,
            "io.modelcontextprotocol/clientInfo": {
              name: "fixture",
              version: "1",
            },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
        {
          origin: "http://localhost:1234",
          "mcp-protocol-version": CURRENT,
          "mcp-method": method,
          "mcp-name": name,
        },
      );
    for (const protocolVersion of ["2025-06-18", "2025-11-25"]) {
      const initialized = yield* older("initialize", { protocolVersion });
      expect(initialized.body).toMatchObject({ result: { protocolVersion } });
    }
    const discovered = yield* modern("server/discover");
    expect(discovered.status).toBe(200);

    const rows = yield* options.runs.query(
      cliInput({ fields: "title", limit: "1" }),
    );
    const pages = yield* options.runs.readPdf(
      cliInput({ key: "PDF2LIVE", "pdf-pages": "3" }),
    );
    const inPages = {
      search: "networks",
      "search-in": "page",
      fields: "matches",
    };
    const found = yield* options.runs.query(cliInput(inPages));
    expect(JSON.parse(found)).toMatchObject({
      rows: [{ values: { matches: [{ key: "PDF2LIVE", pdfPage: 4 }] } }],
    });
    for (const send of [older, modern]) {
      const listed = yield* send("tools/list");
      expect(listed.body).toMatchObject({
        result: { tools: TOOLS.map((name) => ({ name })) },
      });
      const call = (name: string, args: object) =>
        Effect.map(
          send("tools/call", { name, arguments: args }, name),
          ({ body }) => body,
        );
      const answer = yield* call("zotlit_query", { fields: "title", limit: 1 });
      expect(answer).toMatchObject({
        result: { isError: false, content: [{ type: "text", text: rows }] },
      });
      const pageSearch = yield* call("zotlit_query", inPages);
      expect(pageSearch).toMatchObject({
        result: { isError: false, content: [{ text: found }] },
      });
      const guide = yield* call("zotlit_query_guide", {});
      expect(guide).toMatchObject({ result: { isError: false } });
      const read = yield* call("zotlit_read", {
        key: "PDF2LIVE",
        "pdf-pages": 3,
      });
      expect(read).toMatchObject({
        result: { isError: false, content: [{ type: "text", text: pages }] },
      });
      const keyNotFound = yield* call("zotlit_read", { key: "ZZZZ9999" });
      expect(keyNotFound).toMatchObject({ result: { isError: true } });
      for (const args of [{ filter: "(" }, { output: "/tmp/export.json" }]) {
        const refused = yield* call("zotlit_query", args);
        expect(refused).toMatchObject({ result: { isError: true } });
      }
    }
  }),
);

it.effect("frees its port when it closes with a client connected", () =>
  Effect.gen(function* () {
    const options = yield* fixture;
    const agent = yield* Effect.acquireRelease(
      Effect.sync(() => new Agent({ keepAlive: true })),
      (agent) => Effect.sync(() => agent.destroy()),
    );
    const post = client(options.port, agent);
    const scope = yield* Scope.make();
    yield* Scope.provide(Layer.build(localServer(options)), scope);
    const before = yield* post("ping");
    expect(before.status).toBe(200);
    const taken = yield* Effect.flip(Layer.build(localServer(options)));
    expect(taken).toMatchObject({ _tag: "ServeError" });

    yield* Scope.close(scope, Exit.void);
    yield* Layer.build(localServer(options));
    const after = yield* post("ping");
    expect(after.status).toBe(200);
  }),
);

it.effect("serves at the port of the settings and at no other port", () =>
  Effect.gen(function* () {
    const { port: first, runs } = yield* fixture;
    const taken = yield* Effect.acquireDisposable(
      Effect.promise(() => heldPort()),
    );
    const settings = yield* SubscriptionRef.make({
      "mcp.enabled": true,
      "mcp.port": first,
    });
    const change = (
      patch: Partial<Pick<Settings, "mcp.enabled" | "mcp.port">>,
    ) =>
      SubscriptionRef.update(settings, (current) => ({ ...current, ...patch }));
    const services = yield* Layer.build(
      layerLocalMcp.pipe(
        Layer.provide([
          Layer.mock(PluginSettings, {
            changes: Stream.map(SubscriptionRef.changes(settings), (current) =>
              stubService<Settings>("Settings", current),
            ),
          }),
          testNotifier().layer,
          Layer.succeed(QueryService, runs),
          layerPdfScenario(),
          testPluginHost({
            app: stubService<App>("App", {
              secretStorage: stubService<SecretStorage>("SecretStorage", {
                getSecret: () => "secret",
              }),
            }),
          }).layer,
        ]),
      ),
    );
    const reached = (expected: LocalMcpState) =>
      Context.get(services, LocalMcp).changes.pipe(
        Stream.filter((state) => Equal.equals(state, expected)),
        Stream.runHead,
      );
    const post = client(first);

    yield* reached({ kind: "serving", url: mcpUrl(first) });
    const served = yield* post("ping");
    expect(served.status).toBe(200);

    yield* change({ "mcp.port": taken.port });
    yield* reached({ kind: "port-unavailable", port: taken.port });
    const left = yield* Effect.exit(post("ping"));
    expect(Exit.isFailure(left)).toBe(true);

    yield* change({ "mcp.port": first });
    yield* reached({ kind: "serving", url: mcpUrl(first) });
    yield* change({ "mcp.enabled": false });
    yield* reached({ kind: "off" });
  }),
);
