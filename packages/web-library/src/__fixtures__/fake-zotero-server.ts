import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { FakeZoteroApi } from "./fake-zotero-api.ts";
import { CORS_HEADERS, presentedApiKey } from "./fake-zotero-api.ts";

export const FIXTURE_CONTROL_PREFIX = "/__fixture";

export interface FakeZoteroServer extends AsyncDisposable {
  readonly url: string;
  readonly requests: () => number;
  readonly bytes: () => number;
  close(): Promise<void>;
}

export interface FakeZoteroServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly additionalApis?: readonly FakeZoteroApi[];
  readonly advertisedHost?: string;
  readonly control?: (url: URL) => Response | Promise<Response>;
}

export async function startFakeZoteroServer(
  api: FakeZoteroApi | (() => FakeZoteroApi | null),
  {
    host = "127.0.0.1",
    port = 0,
    additionalApis = [],
    advertisedHost = host,
    control,
  }: FakeZoteroServerOptions = {},
): Promise<FakeZoteroServer> {
  let origin = "";
  let requests = 0;
  let bytes = 0;
  const accounts = () => {
    const primary = typeof api === "function" ? api() : api;
    const apis = primary ? [primary, ...additionalApis] : additionalApis;
    for (const account of apis) account.baseUrl = origin;
    return apis;
  };
  async function answer(incoming: IncomingMessage, outgoing: ServerResponse) {
    const url = new URL(incoming.url ?? "/", origin);
    const isControl =
      url.pathname === FIXTURE_CONTROL_PREFIX ||
      url.pathname.startsWith(`${FIXTURE_CONTROL_PREFIX}/`);
    let response: Response;
    let measured = false;
    if (isControl) {
      response = !control
        ? new Response(null, { status: 404 })
        : incoming.method === "OPTIONS"
          ? new Response(null, { status: 204 })
          : await control(url);
      if (control)
        for (const [name, value] of Object.entries(CORS_HEADERS))
          response.headers.set(name, value);
    } else {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (typeof value === "string") headers.set(name, value);
        else if (Array.isArray(value)) headers.set(name, value.join(", "));
      }
      const apis = accounts();
      const presented = presentedApiKey(headers);
      const account =
        apis.find((candidate) => presented !== null && candidate.keys.has(presented)) ?? apis[0];
      if (!account) {
        response = incoming.method === "OPTIONS"
          ? new Response(null, { status: 204, headers: CORS_HEADERS })
          : new Response("Reset the fake API first", { status: 503, headers: CORS_HEADERS });
      } else {
        measured = incoming.method !== "OPTIONS";
        if (measured) requests++;
        response = await account.handle(
          new Request(url, { method: incoming.method ?? "GET", headers }),
        );
      }
    }
    const body = Buffer.from(await response.arrayBuffer());
    if (measured) bytes += body.byteLength;
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(body);
  }
  const server = createServer((incoming, outgoing) => {
    answer(incoming, outgoing).catch((error: unknown) => {
      outgoing.writeHead(500, { "Content-Type": "text/plain" });
      outgoing.end(Error.isError(error) ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  origin = `http://${advertisedHost}:${address.port}`;
  accounts();
  let closed: Promise<void> | undefined;
  const close = () =>
    (closed ??= new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }));
  return {
    url: origin,
    requests: () => requests,
    bytes: () => bytes,
    close,
    [Symbol.asyncDispose]: close,
  };
}
