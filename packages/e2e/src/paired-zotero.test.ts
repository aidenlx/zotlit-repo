import type { Socket } from "node:net";
import { createServer } from "node:net";
import { expect, it } from "vitest";

import {
  waitForBetterBibtex,
  zoteroFetch,
  ZoteroNoReplyError,
} from "./paired-zotero.ts";

it("ends a request that Zotero accepts and never answers with an error that names the request", async () => {
  await using stack = new AsyncDisposableStack();
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stack.defer(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}/api/`;

  const reply = zoteroFetch(baseUrl, "users/0/items/ABCD1234", {
    timeoutMs: 200,
  });

  await expect(reply).rejects.toMatchObject({
    name: ZoteroNoReplyError.name,
    message: `Zotero sent no reply to GET ${baseUrl}users/0/items/ABCD1234 within 200 ms`,
  });
  expect(sockets).toHaveLength(1);
});

it("ends the Better BibTeX wait at the first request that Zotero accepts and never answers", async () => {
  await using stack = new AsyncDisposableStack();
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    if (sockets.length > 1)
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  stack.defer(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}/`;

  const ready = waitForBetterBibtex(baseUrl, 10_000, 200);

  await expect(ready).rejects.toMatchObject({
    name: ZoteroNoReplyError.name,
    message: `Zotero sent no reply to POST ${baseUrl}better-bibtex/json-rpc within 200 ms`,
  });
  expect(sockets).toHaveLength(1);
});
