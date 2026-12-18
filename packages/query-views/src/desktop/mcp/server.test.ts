import { it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { createServer, request } from "node:http";
import { expect } from "vitest";

import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import {
  arrayContaining,
  objectContaining,
} from "@zotlit/shared/__fixtures__/matchers";

import { localServer } from "./server.ts";

import { searchService } from "#__fixtures__/item-query/search-cli.ts";
import { openSearchDatabase } from "#__fixtures__/item-query/search-scenario.ts";

async function freePort() {
  await using server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Expected TCP");
  return address.port;
}
const client = (port: number) =>
  function post(
    method: string,
    params: object = {},
    headers: Record<string, string | undefined> = {},
  ) {
    return new Promise<{ status: number | undefined; text: string }>(
      (resolve, reject) => {
        const req = request(
          {
            hostname: "127.0.0.1",
            port,
            path: "/mcp",
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              ...("authorization" in headers
                ? {}
                : { authorization: "Bearer secret" }),
              ...Object.fromEntries(
                Object.entries(headers).filter(([, v]) => v !== undefined),
              ),
            },
          },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              text += chunk;
            });
            res.on("end", () => {
              expect(res.headers["mcp-session-id"]).toBeUndefined();
              resolve({ status: res.statusCode, text });
            });
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
      },
    );
  };
it.effect(
  "serves the fixture only to authorized local clients for the lifetime of the layer",
  () =>
    Effect.gen(function* () {
      const port = yield* Effect.promise(() => freePort());
      const post = client(port);
      const db = yield* Effect.acquireDisposable(
        Effect.sync(openSearchDatabase),
      );
      const runs = yield* searchService(db.db);
      const expected = yield* runs.query(
        cliInput({ fields: "title", limit: "1" }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(localServer(port, Redacted.make("secret"), runs));
          const conflict = yield* Effect.flip(
            Layer.build(localServer(port, Redacted.make("another"), runs)),
          );
          expect(conflict).toMatchObject({ _tag: "ServeError" });
          yield* Effect.promise(async () => {
            for (const authorization of [undefined, "Bearer wrong"])
              expect((await post("ping", {}, { authorization })).status).toBe(
                401,
              );
            for (const headers of [
              { origin: "https://example.org" },
              { host: "example.org" },
            ])
              expect((await post("ping", {}, headers)).status).toBe(403);
            for (const protocolVersion of ["2025-06-18", "2025-11-25"]) {
              const response = await post("initialize", {
                protocolVersion,
              });
              expect(JSON.parse(response.text)).toMatchObject({
                result: { protocolVersion },
              });
            }
            const current = "2026-07-28";
            const modern = (method: string) =>
              post(
                method,
                {
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": current,
                    "io.modelcontextprotocol/clientInfo": {
                      name: "fixture",
                      version: "1",
                    },
                    "io.modelcontextprotocol/clientCapabilities": {},
                  },
                },
                { "mcp-protocol-version": current, "mcp-method": method },
              );
            expect((await modern("initialize")).status).toBe(404);
            expect((await modern("server/discover")).text).toContain(
              "zotlit-local",
            );
            for (const response of [
              await modern("tools/list"),
              await post("tools/list", {}, { origin: "http://localhost:1234" }),
            ]) {
              expect(JSON.parse(response.text)).toMatchObject({
                result: {
                  tools: arrayContaining(
                    [
                      "zotlit_query",
                      "zotlit_query_values",
                      "zotlit_query_schema",
                      "zotlit_query_guide",
                    ].map((name) => objectContaining({ name })),
                  ),
                },
              });
            }
            const query = (args: object) =>
              post("tools/call", {
                name: "zotlit_query",
                arguments: args,
              });
            const response = await query({ fields: "title", limit: 1 });
            expect(JSON.parse(response.text)).toMatchObject({
              result: {
                isError: false,
                content: [{ type: "text", text: expected }],
              },
            });
            expect(response.text).toContain("title");
            expect(
              JSON.parse((await query({ output: "invalid" })).text),
            ).toMatchObject({ result: { isError: true } });
          });
        }),
      );
      yield* Effect.promise(async () => {
        await expect(post("ping")).rejects.toThrow();
      });
    }).pipe(Effect.scoped),
);
