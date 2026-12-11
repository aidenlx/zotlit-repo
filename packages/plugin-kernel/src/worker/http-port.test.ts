import { it } from "@effect/vitest";
import { Context, Effect, Fiber, Layer, Queue } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { describe, expect } from "vitest";

import type { HttpMessagePort, HttpPortSend } from "./http-port.ts";
import { layerHostHttpPort, layerPortHttpClient } from "./http-port.ts";

const KEY = "portkey0123456789abcdef0";
const URL_WITH_KEY = `https://api.zotero.org/users/1/items?key=${KEY}`;

const portClient = (send: HttpPortSend) =>
  Effect.gen(function* () {
    const { port1, port2 } = new MessageChannel();
    const sent: unknown[] = [];
    const host: HttpMessagePort = {
      set onmessage(receive: HttpMessagePort["onmessage"]) {
        port1.onmessage = receive;
      },
      get onmessage() {
        return port1.onmessage;
      },
      postMessage: (message, transfer) => {
        sent.push(message);
        port1.postMessage(message, transfer);
      },
      close: () => port1.close(),
    };
    const context = yield* Layer.build(
      Layer.merge(
        layerHostHttpPort(host, send, ["test"]),
        layerPortHttpClient(port2),
      ),
    );
    return { client: Context.get(context, HttpClient.HttpClient), sent };
  });

describe("the HttpClient of a Worker over a request port", () => {
  it.effect(
    "sends the request headers and gives the status and the headers of the answer, a repeated header joined",
    () =>
      Effect.gen(function* () {
        const seen: Parameters<HttpPortSend>[0][] = [];
        const { client } = yield* portClient(async (request) => {
          seen.push(request);
          return {
            status: 429,
            headers: {
              "Retry-After": "3",
              Backoff: "5",
              "Last-Modified-Version": "7",
              link: ["<a>", "<b>"],
            },
            arrayBuffer: new TextEncoder().encode("Too many").buffer,
          };
        });
        const response = yield* client.execute(
          HttpClientRequest.get("https://api.zotero.org/users/1/items").pipe(
            HttpClientRequest.setUrlParam("since", "4"),
            HttpClientRequest.setHeaders({
              "Zotero-API-Key": KEY,
              "If-Modified-Since-Version": "4",
            }),
          ),
        );
        expect(seen).toEqual([
          {
            url: "https://api.zotero.org/users/1/items?since=4",
            method: "GET",
            headers: {
              "zotero-api-key": KEY,
              "if-modified-since-version": "4",
            },
            throw: false,
          },
        ]);
        expect(response.status).toBe(429);
        expect(response.headers).toMatchObject({
          "retry-after": "3",
          backoff: "5",
          "last-modified-version": "7",
          link: "<a>, <b>",
        });
        const text = yield* response.text;
        expect(text).toBe("Too many");
      }).pipe(Effect.scoped),
  );

  it.effect("moves the body of an answer to the Worker, not a copy", () =>
    Effect.gen(function* () {
      const body = new TextEncoder().encode('[{"key":"ABCD2345"}]').buffer;
      const { client } = yield* portClient(async () => ({
        status: 200,
        headers: {},
        arrayBuffer: body,
      }));
      const response = yield* client.get(
        "https://api.zotero.org/users/1/items",
      );
      const json = yield* response.json;
      expect(json).toEqual([{ key: "ABCD2345" }]);
      expect(body.detached).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "fails with a TransportError that carries only the name of the failure across the port",
    () =>
      Effect.gen(function* () {
        const { client, sent } = yield* portClient(async () => {
          throw new TypeError(`net::ERR_FAILED ${URL_WITH_KEY}`);
        });
        const failure = yield* Effect.flip(client.get(URL_WITH_KEY));
        expect(failure.reason._tag).toBe("TransportError");
        expect(failure.reason.cause).toMatchObject({ name: "TypeError" });
        expect(sent).toEqual([{ _tag: "failed", id: 0, name: "TypeError" }]);
        expect(String(failure.reason.cause)).not.toContain(KEY);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "drops the answer of an interrupted request and answers the next one",
    () =>
      Effect.gen(function* () {
        const asked = yield* Queue.unbounded<() => void>();
        const { client } = yield* portClient(
          (request) =>
            new Promise((resolve) => {
              Queue.offerUnsafe(asked, () =>
                resolve({
                  status: 200,
                  headers: {},
                  arrayBuffer: new TextEncoder().encode(request.url).buffer,
                }),
              );
            }),
        );
        const first = yield* Effect.forkChild(
          client.get("https://api.zotero.org/first"),
          { startImmediately: true },
        );
        const answerFirst = yield* Queue.take(asked);
        yield* Fiber.interrupt(first);
        answerFirst();
        const second = yield* Effect.forkChild(
          Effect.flatMap(
            client.get("https://api.zotero.org/second"),
            (response) => response.text,
          ),
          { startImmediately: true },
        );
        (yield* Queue.take(asked))();
        const answered = yield* Fiber.join(second);
        expect(answered).toBe("https://api.zotero.org/second");
      }).pipe(Effect.scoped),
  );
});
