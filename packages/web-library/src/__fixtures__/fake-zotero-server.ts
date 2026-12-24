import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { arrayBuffer, text } from "node:stream/consumers";

import { API_CONTROL_PATH, FixtureApiControls } from "./api-controls.ts";
import type { FakeZoteroApi } from "./fake-zotero-api.ts";
import {
  CORS_HEADERS,
  FAKE_FILE_HOST,
  LostAnswer,
  presentedApiKey,
} from "./fake-zotero-api.ts";
import {
  changeLibrary,
  libraryState,
  LIBRARY_CHANGE_PATH,
  LIBRARY_PAGE_PATH,
  LIBRARY_STATE_PATH,
} from "./library-changes.ts";
import { libraryControlPage } from "./library-control-page.ts";

export { API_OPERATIONS, requestApiControl } from "./api-controls.ts";
export type { ApiControl } from "./api-controls.ts";

export { LIBRARY_OPERATIONS, requestLibraryChange } from "./library-changes.ts";
export type { LibraryChange } from "./library-changes.ts";

export const FIXTURE_CONTROL_PREFIX = "/__fixture";

type ControlRoute = (
  url: URL,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
) => Response | Promise<Response>;

export async function jsonPost(
  incoming: IncomingMessage,
  apply: (input: unknown) => Response | Promise<Response>,
): Promise<Response> {
  if (incoming.method !== "POST") return new Response(null, { status: 404 });
  if (incoming.headers["content-type"] !== "application/json")
    return new Response("Use application/json", { status: 415 });
  try {
    return await apply(JSON.parse(await text(incoming)));
  } catch (error) {
    return new Response(Error.isError(error) ? error.message : String(error), {
      status: 400,
    });
  }
}

export interface FakeZoteroServer extends AsyncDisposable {
  readonly url: string;
  readonly port: number;
  readonly requests: () => number;
  readonly bytes: () => number;
  resetApiControls(): void;
  /** Lets the process end while the server listens. */
  unref(): void;
  close(): Promise<void>;
}

export interface FakeZoteroServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly additionalApis?: readonly FakeZoteroApi[];
  readonly advertisedHost?: string;
  readonly advertisedOrigin?: string;
  readonly control?: ControlRoute;
  readonly corsControlPrefixes?: readonly string[];
}

export async function startFakeZoteroServer(
  api: FakeZoteroApi | (() => FakeZoteroApi | null),
  {
    host = "127.0.0.1",
    port = 0,
    additionalApis = [],
    advertisedHost = host,
    advertisedOrigin,
    control,
    corsControlPrefixes = [],
  }: FakeZoteroServerOptions = {},
): Promise<FakeZoteroServer> {
  let origin = "";
  let requests = 0;
  let bytes = 0;
  const accounts = () => {
    const primary = typeof api === "function" ? api() : api;
    const apis = primary ? [primary, ...additionalApis] : additionalApis;
    for (const account of apis) {
      account.baseUrl = origin;
      account.neighbours.clear();
      for (const other of apis) {
        if (other !== account) account.neighbours.add(other);
      }
    }
    return apis;
  };
  const apiControls = new FixtureApiControls();
  const controlRoutes = new Map<string, ControlRoute>([
    [
      API_CONTROL_PATH,
      (_url, incoming) => {
        if (incoming.method === "GET") return Response.json(apiControls.state(accounts()));
        return jsonPost(incoming, (input) =>
          Response.json(apiControls.apply(accounts(), input)),
        );
      },
    ],
    [
      LIBRARY_PAGE_PATH,
      (_url, incoming) =>
        incoming.method === "GET"
          ? new Response(libraryControlPage(), {
              headers: { "Content-Type": "text/html; charset=utf-8" },
            })
          : new Response(null, { status: 404 }),
    ],
    [
      LIBRARY_STATE_PATH,
      (_url, incoming) =>
        incoming.method === "GET"
          ? Response.json(libraryState(accounts()))
          : new Response(null, { status: 404 }),
    ],
    [
      LIBRARY_CHANGE_PATH,
      (_url, incoming) =>
        jsonPost(incoming, (input) =>
          Response.json(changeLibrary(accounts(), input)),
        ),
    ],
  ]);
  async function answer(incoming: IncomingMessage, outgoing: ServerResponse) {
    const url = new URL(incoming.url ?? "/", origin);
    const isControl =
      url.pathname === FIXTURE_CONTROL_PREFIX ||
      url.pathname.startsWith(`${FIXTURE_CONTROL_PREFIX}/`);
    let response: Response;
    let measured = false;
    if (isControl) {
      const builtIn = controlRoutes.get(url.pathname);
      const route = builtIn ?? control;
      const cors =
        !builtIn &&
        corsControlPrefixes.some(
          (prefix) =>
            url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
        );
      response = !route
        ? new Response(null, { status: 404 })
        : incoming.method === "OPTIONS"
          ? new Response(null, { status: cors ? 204 : 404 })
          : await route(url, incoming, outgoing);
      if (route && cors)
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
          new Request(url, {
            method: incoming.method ?? "GET",
            headers,
            ...(incoming.method === "POST" && {
              body: await arrayBuffer(incoming),
            }),
          }),
          apiControls,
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
      if (error instanceof LostAnswer) {
        outgoing.destroy();
        return;
      }
      outgoing.writeHead(500, { "Content-Type": "text/plain" });
      outgoing.end(Error.isError(error) ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  origin = advertisedOrigin ?? `http://${advertisedHost}:${address.port}`;
  accounts();
  let closed: Promise<void> | undefined;
  const close = () =>
    (closed ??= new Promise<void>((resolve, reject) => {
      apiControls.release();
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }));
  return {
    url: origin,
    port: address.port,
    requests: () => requests,
    bytes: () => bytes,
    resetApiControls: () => apiControls.reset(),
    unref: () => void server.unref(),
    close,
    [Symbol.asyncDispose]: close,
  };
}

/** A phone cannot reach the https address of Zotero's file host at the stand-in, so its files get an http address of their own. */
export async function startFakeFileHost(
  api: FakeZoteroApi,
  {
    host = "127.0.0.1",
    advertisedHost = host,
  }: Pick<FakeZoteroServerOptions, "host" | "advertisedHost"> = {},
) {
  const server = createServer((incoming, outgoing) => {
    const { method, url } = incoming;
    void api
      .handle(new Request(`${FAKE_FILE_HOST}${url}`, { method }))
      .then(async (answer) => {
        outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
        outgoing.end(Buffer.from(await answer.arrayBuffer()));
      });
  });
  await new Promise<void>((done) => server.listen(0, host, done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${advertisedHost}:${port}`,
    port,
    unref: () => void server.unref(),
    close: () => new Promise((done) => server.close(done)),
  };
}

/** Runs in the page of Obsidian: sends its requests for Zotero's file host to the stand-in. */
export function redirectFileHost(
  _context: unknown,
  { host, to }: { host: string; to: string },
): void {
  type Send = (
    plugin: string,
    method: string,
    options?: { url?: unknown },
  ) => Promise<unknown>;
  const capacitor = Reflect.get(globalThis, "Capacitor") as { nativePromise: Send };
  const send = capacitor.nativePromise.bind(capacitor);
  capacitor.nativePromise = (plugin, method, options) =>
    send(
      plugin,
      method,
      typeof options?.url === "string" && options.url.startsWith(host)
        ? { ...options, url: to + options.url.slice(host.length) }
        : options,
    );
}
