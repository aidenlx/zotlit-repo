import { Stream } from "effect";
import { Buffer } from "node:buffer";
import { request } from "node:http";
import { expect, it } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";

import {
  buildLocalServer,
  LOCAL_TOKEN,
  PLUGIN_VERSION,
} from "./__fixtures__/local-server.ts";

import { platformSettings } from "#__fixtures__/platform-settings.ts";

const HEADERS = {
  authorization: `Bearer ${LOCAL_TOKEN}`,
  "x-zotlit-client-version": PLUGIN_VERSION,
  "content-type": "application/json",
};

const READER_ACTIVE = {
  event: "reader/active",
  itemID: 11,
  attachmentID: 22,
  selected: [33],
};

async function whenListening(
  service: Awaited<ReturnType<typeof buildLocalServer>>,
): Promise<number> {
  const bound = service.runtime.runSync(service.server.effectivePort);
  if (bound !== null) return bound;
  return await new Promise<number>((resolve) => {
    const off = subscribe(
      service.runtime,
      Stream.drop(service.server.effectivePortChanges, 1),
      (port) => {
        if (port === null) return;
        off();
        resolve(port);
      },
    );
  });
}

async function start(stack: AsyncDisposableStack) {
  const service = await buildLocalServer(
    {
      definition: platformSettings,
      overrides: { "server.enabled": true, "server.port": 0 },
    },
    stack,
  );
  return { service, port: await whenListening(service) };
}

async function post(
  port: number,
  {
    path,
    headers,
    body,
  }: {
    path: string;
    headers: Record<string, string>;
    body: unknown;
  },
): Promise<{ status: number; body: string }> {
  const text = JSON.stringify(body);
  return await new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          ...headers,
          "content-length": String(Buffer.byteLength(text)),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(text);
  });
}

it("serves a notify event through ObsidianApi", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, port } = await start(stack);

  const res = await fetch(`http://127.0.0.1:${port}/zotlit/v1/notify`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify(READER_ACTIVE),
  });

  expect(res.status).toBe(204);
  expect(service.runtime.runSync(service.server.readerTarget)).toEqual({
    itemID: 11,
    attachmentID: 22,
    selected: [33],
  });
  expect(service.runtime.runSync(service.server.readerClosed)).toBe(false);
});

it("decodes an unknown event to unknown and ignores it", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, port } = await start(stack);

  const res = await fetch(`http://127.0.0.1:${port}/zotlit/v1/notify`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ event: "future/event" }),
  });

  expect(res.status).toBe(204);
  expect(service.runtime.runSync(service.server.readerTarget)).toBe(null);
  expect(service.runtime.runSync(service.server.readerClosed)).toBe(false);
});

it("answers 400 when the notify payload does not match the contract", async () => {
  await using stack = new AsyncDisposableStack();
  const { port } = await start(stack);

  const res = await fetch(`http://127.0.0.1:${port}/zotlit/v1/notify`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ event: "reader/active" }),
  });

  expect(res.status).toBe(400);
  await expect(res.json()).resolves.toMatchObject({
    code: "invalid_request",
    status: 400,
  });
});

it("answers 401 when the bearer token is not valid", async () => {
  await using stack = new AsyncDisposableStack();
  const { port } = await start(stack);

  const res = await fetch(`http://127.0.0.1:${port}/zotlit/v1/notify`, {
    method: "POST",
    headers: { ...HEADERS, authorization: "Bearer wrong-token" },
    body: JSON.stringify(READER_ACTIVE),
  });

  expect(res.status).toBe(401);
  await expect(res.json()).resolves.toMatchObject({
    code: "unauthorized",
    status: 401,
  });
});

it("answers 426 when the Companion is older than the plugin", async () => {
  await using stack = new AsyncDisposableStack();
  const { port } = await start(stack);

  const res = await fetch(`http://127.0.0.1:${port}/zotlit/v1/notify`, {
    method: "POST",
    headers: { ...HEADERS, "x-zotlit-client-version": "0.0.0" },
    body: JSON.stringify(READER_ACTIVE),
  });

  expect(res.status).toBe(426);
  await expect(res.json()).resolves.toMatchObject({
    code: "client_update_required",
    status: 426,
    minimum_version: PLUGIN_VERSION,
  });
});

it("refuses a Host header that is not loopback", async () => {
  await using stack = new AsyncDisposableStack();
  const { service, port } = await start(stack);

  const res = await post(port, {
    path: "/zotlit/v1/notify",
    headers: { ...HEADERS, host: "evil.example" },
    body: READER_ACTIVE,
  });

  expect(res.status).toBe(403);
  expect(service.runtime.runSync(service.server.readerTarget)).toBe(null);
});
