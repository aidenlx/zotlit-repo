import type { Handler } from "#obsidian/local-server/http-router.ts";
import { Effect, Scope } from "effect";
import { Buffer } from "node:buffer";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { expect, it, vi } from "vitest";

import { logServices } from "@zotlit/plugin-kernel/effect-log.ts";
import { openScope } from "@zotlit/plugin-kernel/effect-scope.ts";

import { makeHandler } from "./node-http-server.ts";

import * as Response from "#obsidian/local-server/http-server-response.ts";

async function exchange(app: Handler<never>, request: string) {
  await using lifetime = new AsyncDisposableStack();
  const { scope, close } = openScope();
  lifetime.defer(close);
  const handler = Effect.runSyncWith(logServices)(
    makeHandler(app, { hostname: () => "localhost" }).pipe(
      Scope.provide(scope),
    ),
  );
  await using server = createServer(handler);
  server.keepAliveTimeout = 5000;
  server.prependListener("request", (_req, res) => {
    res.sendDate = false;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
  socket.write(request);
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

const closed = "Connection: close\r\n";
const get = `GET / HTTP/1.1\r\nHost: localhost\r\n${closed}\r\n`;
const empty = () => Effect.succeed(Response.empty());
const text = () => Effect.succeed(Response.text("café"));
const textType = "content-type: text/plain; charset=UTF-8\r\n";
const empty204 = `HTTP/1.1 204 No Content\r\n${closed}\r\n`;
const emptyChunk = "Transfer-Encoding: chunked\r\n\r\n0\r\n\r\n";

it("counts text bytes in the response", async () => {
  expect(await exchange(text, get)).toBe(
    `HTTP/1.1 200 OK\r\n${textType}content-length: 5\r\n${closed}\r\ncafé`,
  );
});

it("ends an empty response after the headers", async () => {
  expect(await exchange(empty, get)).toBe(empty204);
});

it("keeps the content type for HEAD and omits the body and length", async () => {
  expect(await exchange(text, get.replace("GET", "HEAD"))).toBe(
    `HTTP/1.1 200 OK\r\n${textType}${closed}\r\n`,
  );
});

it("rejects an invalid request URL before dispatch", async () => {
  const app = vi.fn(text);
  expect(await exchange(app, get.replace("GET /", "OPTIONS *"))).toBe(
    `HTTP/1.1 400 Bad Request\r\n${closed}${emptyChunk}`,
  );
  expect(app).not.toHaveBeenCalled();
});

it("answers 500 and logs the error when a handler throws", async () => {
  const error = new Error("handler failed");
  using sink = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(
    await exchange(() => {
      throw error;
    }, get),
  ).toBe(
    `HTTP/1.1 500 Internal Server Error\r\n${textType}content-length: 21\r\n${closed}\r\nInternal Server Error`,
  );
  expect(sink).toHaveBeenCalledWith(error);
});

it("answers a non-Error defect with an empty 500", async () => {
  const fail = vi.fn<() => Promise<never>>().mockRejectedValue("failed");
  expect(await exchange(() => Effect.promise(() => fail()), get)).toBe(
    `HTTP/1.1 500 Internal Server Error\r\n${closed}${emptyChunk}`,
  );
});

it("serves the next request after an unread body on the same socket", async () => {
  const body = "a".repeat(100000);
  const responses = await exchange(
    empty,
    `POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${body.length}\r\n\r\n${body}${get}`,
  );
  expect(responses).toBe(
    `HTTP/1.1 204 No Content\r\nConnection: keep-alive\r\nKeep-Alive: timeout=5\r\n\r\n${empty204}`,
  );
});
