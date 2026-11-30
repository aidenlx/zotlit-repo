import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { FakeZoteroApi } from "./fake-zotero-api.ts";
import { presentedApiKey } from "./fake-zotero-api.ts";

export const FIXTURE_CONTROL_PREFIX = "/__fixture";

export interface FakeZoteroServer extends AsyncDisposable {
  readonly url: string;
  close(): Promise<void>;
}

export interface FakeZoteroServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly additionalApis?: readonly FakeZoteroApi[];
}

async function relay(
  { apis, origin }: { apis: readonly [FakeZoteroApi, ...FakeZoteroApi[]]; origin: string },
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  const url = new URL(incoming.url ?? "/", origin);
  if (url.pathname === FIXTURE_CONTROL_PREFIX || url.pathname.startsWith(`${FIXTURE_CONTROL_PREFIX}/`)) {
    outgoing.writeHead(404);
    outgoing.end();
    return;
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const presented = presentedApiKey(headers);
  const api = apis.find((candidate) => presented !== null && candidate.keys.has(presented)) ?? apis[0];
  const response = await api.handle(
    new Request(url, {
      method: incoming.method ?? "GET",
      headers,
    }),
  );
  const body = Buffer.from(await response.arrayBuffer());
  outgoing.writeHead(response.status, Object.fromEntries(response.headers));
  outgoing.end(body);
}

export async function startFakeZoteroServer(
  api: FakeZoteroApi,
  { host = "127.0.0.1", port = 0, additionalApis = [] }: FakeZoteroServerOptions = {},
): Promise<FakeZoteroServer> {
  const apis = [api, ...additionalApis] as const;
  let origin = "";
  const server = createServer((incoming, outgoing) => {
    relay({ apis, origin }, incoming, outgoing).catch((error: unknown) => {
      outgoing.writeHead(500, { "Content-Type": "text/plain" });
      outgoing.end(Error.isError(error) ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  origin = `http://${host}:${address.port}`;
  for (const account of apis) account.baseUrl = origin;
  let closed: Promise<void> | undefined;
  const close = () =>
    (closed ??= new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }));
  return { url: origin, close, [Symbol.asyncDispose]: close };
}
