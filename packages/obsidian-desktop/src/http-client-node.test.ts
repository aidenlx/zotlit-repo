import { it } from "@effect/vitest";
import { Effect, Exit, Layer, ManagedRuntime, Option } from "effect";
import type { HttpClientError, HttpMethod } from "effect/http";
import { HttpBody, HttpClient, HttpClientRequest } from "effect/http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, vi } from "vitest";

import { fakeFetchClient } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { runtimeServices } from "@zotlit/plugin-kernel/effect-services.ts";
import { FileTransfer } from "@zotlit/plugin-kernel/file-transfer.ts";
import {
  layerZoteroHttp,
  ZoteroHttp,
} from "@zotlit/plugin-kernel/zotero-http.ts";

import { layerNodeHttpClient } from "./http-client-node.ts";
import type { ProxyChoice } from "./proxy.ts";

const NO_PORT = "127.0.0.1:9";

const runtime = ManagedRuntime.make(
  layerZoteroHttp.pipe(
    Layer.provide(
      layerNodeHttpClient({
        proxy: Effect.succeed("system"),
        resolveProxy: async () => `PROXY ${NO_PORT}`,
        requestUrl: fakeFetchClient(() => Promise.reject(new Error("unused"))),
      }),
    ),
    Layer.provideMerge(Layer.succeedContext(runtimeServices)),
  ),
);
afterAll(() => runtime.dispose());

interface Answer {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

function exchange(
  origin: string,
  {
    path = "/",
    method = "GET",
    headers = {},
    body,
    signal,
  }: {
    path?: string;
    method?: HttpMethod.HttpMethod;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  } = {},
): Promise<Exit.Exit<Answer, HttpClientError.HttpClientError>> {
  const request = HttpClientRequest.make(method)(`${origin}${path}`, {
    body: body === undefined ? undefined : HttpBody.text(body),
  }).pipe(HttpClientRequest.setHeaders(headers));
  return runtime.runPromiseExit(
    Effect.gen(function* () {
      const response = yield* (yield* ZoteroHttp).execute(request);
      return {
        status: response.status,
        headers: new Headers(response.headers),
        text: yield* response.text,
      };
    }),
    { signal },
  );
}

async function send(
  origin: string,
  init?: Parameters<typeof exchange>[1],
): Promise<Answer> {
  const exit = await exchange(origin, init);
  if (Exit.isFailure(exit)) throw new Error("the exchange failed");
  return exit.value;
}

type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>;

async function serve(
  handler: Handler,
): Promise<{ origin: string } & AsyncDisposable> {
  const server = createServer((request, response) => {
    void handler(request, response);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    [Symbol.asyncDispose]: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

function record(): {
  handler: Handler;
  arrived: Promise<{ method: string; headers: IncomingMessage["headers"] }>;
  body: Promise<string>;
} {
  const arrived = Promise.withResolvers<{
    method: string;
    headers: IncomingMessage["headers"];
  }>();
  const body = Promise.withResolvers<string>();
  return {
    arrived: arrived.promise,
    body: body.promise,
    handler: async (request, response) => {
      arrived.resolve({
        method: request.method!,
        headers: request.headers,
      });
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      body.resolve(Buffer.concat(chunks).toString("utf-8"));
      response.writeHead(200).end("ok");
    },
  };
}

describe("ZoteroHttp over node:http", () => {
  it("resolves the status, headers, and body the server answered", async () => {
    await using server = await serve((_, response) => {
      response.writeHead(201, { "X-Answer": "42" }).end("hello");
    });

    const response = await send(server.origin, { path: "/items" });

    expect(response.status).toBe(201);
    expect(response.headers.get("x-answer")).toBe("42");
    expect(response.text).toBe("hello");
  });

  it("resolves a refusal as a status, rather than rejecting", async () => {
    await using server = await serve((_, response) => {
      response.writeHead(403).end("Local API is not enabled");
    });

    const response = await send(server.origin);

    expect(response.status).toBe(403);
    expect(response.text).toBe("Local API is not enabled");
  });

  it("sends the method, the headers, and the body it was given", async () => {
    const seen = record();
    await using server = await serve(seen.handler);

    await send(server.origin, {
      method: "POST",
      headers: {
        "Zotero-Allowed-Request": "1",
        "Content-Type": "application/json",
      },
      body: '{"jsonrpc":"2.0"}',
    });

    const { method, headers } = await seen.arrived;
    expect(method).toBe("POST");
    expect(headers["zotero-allowed-request"]).toBe("1");
    expect(headers["content-type"]).toBe("application/json");
    expect(await seen.body).toBe('{"jsonrpc":"2.0"}');
  });

  it("measures the body, so no request arrives without a content length", async () => {
    const seen = record();
    await using server = await serve(seen.handler);

    await send(server.origin, { method: "POST", body: "héllo" });

    const { headers } = await seen.arrived;
    expect(headers["content-length"]).toBe("6");
    expect(headers["transfer-encoding"]).toBeUndefined();
  });

  it("sends no origin and no user agent, which is what Zotero refuses on", async () => {
    const seen = record();
    await using server = await serve(seen.handler);

    await send(server.origin);

    const { headers } = await seen.arrived;
    expect(headers.origin).toBeUndefined();
    expect(headers["user-agent"]).toBeUndefined();
  });

  it("sends Zotero's header and no trace context, over a kept-alive connection", async () => {
    const seen = record();
    await using server = await serve(seen.handler);

    await send(server.origin);

    const { headers } = await seen.arrived;
    expect(headers["zotero-allowed-request"]).toBe("1");
    expect(headers.traceparent).toBeUndefined();
    expect(headers.b3).toBeUndefined();
    expect(headers.connection).toBe("keep-alive");
  });

  it("reaches loopback with a proxy in the environment, rather than through it", async () => {
    const seen = record();
    await using server = await serve(seen.handler);
    using _env = {
      [Symbol.dispose]: () => {
        vi.unstubAllEnvs();
      },
    };
    for (const variable of ["http_proxy", "HTTP_PROXY", "ALL_PROXY"]) {
      vi.stubEnv(variable, "http://127.0.0.1:9/");
    }
    vi.stubEnv("NO_PROXY", "");

    const response = await send(server.origin);

    expect(response.status).toBe(200);
    expect((await seen.arrived).headers.host).toBe(
      server.origin.replace("http://", ""),
    );
  });

  it("asks for gzip and gives the body unpacked", async () => {
    const packed = gzipSync('[{"key":"ABCD2345"}]');
    await using server = await serve((request, response) => {
      if (request.headers["accept-encoding"] !== "gzip")
        return void response.writeHead(406).end();
      response
        .writeHead(200, {
          "Content-Encoding": "gzip",
          "Content-Length": packed.length,
          "Last-Modified-Version": "7",
        })
        .end(packed);
    });

    const response = await send(server.origin);

    expect(response.text).toBe('[{"key":"ABCD2345"}]');
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "last-modified-version": "7",
    });
    expect(response.headers.has("content-encoding")).toBe(false);
  });

  it("answers a 204 with an empty body", async () => {
    await using server = await serve((_, response) => {
      response.writeHead(204).end();
    });

    const response = await send(server.origin, { method: "PATCH" });

    expect(response.status).toBe(204);
    expect(response.text).toBe("");
  });

  it("keeps every value of a header the answer repeats, joined", async () => {
    await using server = await serve((_, response) => {
      response.writeHead(200, { Link: ["<a>; rel=next", "<b>; rel=last"] });
      response.end("ok");
    });

    const response = await send(server.origin);

    expect(response.headers.get("link")).toBe("<a>; rel=next, <b>; rel=last");
  });

  it("fails with a transport error when nothing holds the port", async () => {
    const closed = await serve((_, response) => {
      response.end();
    });
    const { origin } = closed;
    await closed[Symbol.asyncDispose]();

    const exit = await exchange(origin);

    const error = Exit.findErrorOption(exit);
    expect(Option.isSome(error) && error.value.reason._tag).toBe(
      "TransportError",
    );
  });

  it("interrupts the exchange when the signal aborts before the answer", async () => {
    const arrived = Promise.withResolvers<void>();
    await using server = await serve(() => arrived.resolve());
    const controller = new AbortController();

    const pending = exchange(server.origin, { signal: controller.signal });
    await arrived.promise;
    controller.abort();

    expect(Exit.hasInterrupts(await pending)).toBe(true);
  });

  it("interrupts the exchange when the signal aborts mid-body", async () => {
    const started = Promise.withResolvers<void>();
    await using server = await serve((_, response) => {
      response.writeHead(200, { "Content-Length": "10" }).write("half");
      started.resolve();
    });
    const controller = new AbortController();

    const pending = exchange(server.origin, { signal: controller.signal });
    await started.promise;
    controller.abort();

    expect(Exit.hasInterrupts(await pending)).toBe(true);
  });

  it("interrupts an already-aborted signal without reaching the server", async () => {
    const arrived = Promise.withResolvers<void>();
    await using server = await serve((_, response) => {
      arrived.resolve();
      response.end("ok");
    });
    let reached = false;
    void arrived.promise.then(() => (reached = true));

    const exit = await exchange(server.origin, { signal: AbortSignal.abort() });

    expect(Exit.hasInterrupts(exit)).toBe(true);
    expect(reached).toBe(false);
  });
});

describe("the way of a request", () => {
  const REMOTE = "http://zotero.example/items";

  const textOf = (
    url: string,
    { proxy, system }: { readonly proxy: ProxyChoice; readonly system: string },
  ) =>
    Effect.runPromise(
      Effect.flatMap(
        Effect.flatMap(HttpClient.HttpClient, (client) => client.get(url)),
        (response) => response.text,
      ).pipe(
        Effect.provide(
          layerNodeHttpClient({
            proxy: Effect.succeed(proxy),
            resolveProxy: async () => system,
            requestUrl: fakeFetchClient(async () => new Response("requestUrl")),
          }),
        ),
      ),
    );

  const echo = () =>
    serve((request, response) => {
      response.end(`node ${request.url}`);
    });

  it.effect(
    "reports the Node route and never follows a streaming GET into a buffered proxy",
    () =>
      Effect.gen(function* () {
        const encodings: string[] = [];
        const server = yield* Effect.acquireDisposable(
          Effect.promise(() =>
            serve((request, response) => {
              encodings.push(String(request.headers["accept-encoding"]));
              if (request.method === "GET")
                response.writeHead(302, { location: REMOTE });
              response.end();
            }),
          ),
        );
        let buffered = 0;
        const node = layerNodeHttpClient({
          proxy: Effect.succeed("system"),
          resolveProxy: async () => "SOCKS5 127.0.0.1:1080",
          requestUrl: fakeFetchClient(async () => {
            buffered++;
            return new Response("unexpected");
          }),
        });
        const routes: boolean[] = [];
        const result = yield* Effect.gen(function* () {
          const http = yield* HttpClient.HttpClient;
          yield* http.head(server.origin).pipe(
            Effect.provideService(FileTransfer, {
              kind: "probe",
              route: (value) => {
                routes.push(value);
              },
            }),
          );
          return yield* Effect.exit(
            http
              .get(server.origin)
              .pipe(Effect.provideService(FileTransfer, { kind: "stream" })),
          );
        }).pipe(Effect.provide(node));
        expect(routes).toEqual([true]);
        expect(encodings).toEqual(["identity", "identity"]);
        expect(Exit.isFailure(result)).toBe(true);
        expect(buffered).toBe(0);
      }),
  );

  it("goes through the system proxy", async () => {
    await using proxy = await echo();
    const system = `PROXY ${new URL(proxy.origin).host}`;

    expect(await textOf(REMOTE, { proxy: "system", system })).toBe(
      `node ${REMOTE}`,
    );
  });

  it.each(["SOCKS5 127.0.0.1:9", `PROXY ${NO_PORT};DIRECT`])(
    "goes through requestUrl when the system answers %s",
    async (system) => {
      expect(await textOf(REMOTE, { proxy: "system", system })).toBe(
        "requestUrl",
      );
    },
  );

  it("goes through the proxy that the user typed, not through the one of the system", async () => {
    await using proxy = await echo();

    expect(
      await textOf(REMOTE, {
        proxy: { origin: proxy.origin },
        system: `PROXY ${NO_PORT}`,
      }),
    ).toBe(`node ${REMOTE}`);
  });

  it("goes straight to the server when the user turned the proxy off", async () => {
    await using server = await echo();
    const outsideLoopback = `${server.origin.replace("127.0.0.1", "0.0.0.0")}/items`;

    expect(
      await textOf(outsideLoopback, {
        proxy: "none",
        system: `PROXY ${NO_PORT}`,
      }),
    ).toBe("node /items");
  });

  it("ends at the server that a redirect names, through the way of that server", async () => {
    await using proxy = await echo();
    await using first = await serve((_request, response) => {
      response.writeHead(302, { location: REMOTE }).end();
    });

    expect(
      await textOf(`${first.origin}/items`, {
        proxy: { origin: proxy.origin },
        system: "DIRECT",
      }),
    ).toBe(`node ${REMOTE}`);
  });

  it("goes straight to a server on this computer with a typed proxy", async () => {
    await using server = await echo();

    expect(
      await textOf(`${server.origin}/items`, {
        proxy: { origin: `http://${NO_PORT}` },
        system: "DIRECT",
      }),
    ).toBe("node /items");
  });
});
