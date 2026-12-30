import { it } from "@effect/vitest";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Scope,
} from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { HttpMessagePort } from "./http-port.ts";
import { layerHostHttpPort, layerPortHttpClient } from "./http-port.ts";

const KEY = "portkey0123456789abcdef0";
const URL_WITH_KEY = `https://api.zotero.org/users/1/items?key=${KEY}`;

const hostPort = (port: MessagePort) => {
  const cancels: Array<() => void> = [];
  let cancelCount = 0;
  const cancelled = (count: number) =>
    new Promise<void>((resolve) => {
      const check = () =>
        cancelCount >= count ? resolve() : cancels.push(check);
      check();
    });
  const sent: unknown[] = [];
  const host: HttpMessagePort = {
    set onmessage(receive: HttpMessagePort["onmessage"]) {
      port.onmessage =
        receive &&
        ((event) => {
          if ((event.data as { _tag?: unknown })._tag === "cancel") {
            cancelCount++;
            for (const check of cancels.splice(0)) check();
          }
          receive(event);
        });
    },
    get onmessage() {
      return port.onmessage;
    },
    postMessage: (message, transfer) => {
      sent.push(message);
      port.postMessage(message, transfer);
    },
    close: () => port.close(),
  };
  return { host, cancelled, sent };
};

type Answer = (
  request: HttpClientRequest.HttpClientRequest,
  url: string,
) => Effect.Effect<Response, HttpClientError.HttpClientError>;

const windowClient = (answer: Answer) =>
  HttpClient.make((request, url) =>
    Effect.map(answer(request, url.href), (response) =>
      HttpClientResponse.fromWeb(request, response),
    ),
  );

const portClient = (answer: Answer) =>
  Effect.gen(function* () {
    const { port1, port2 } = new MessageChannel();
    const { host, cancelled, sent } = hostPort(port1);
    const context = yield* Layer.build(
      Layer.merge(
        layerHostHttpPort(host, windowClient(answer), ["test"]),
        layerPortHttpClient(port2, { concurrency: 4 }),
      ),
    );
    return {
      client: Context.get(context, HttpClient.HttpClient),
      cancelled,
      sent,
    };
  });

const held = Effect.gen(function* () {
  const asked = yield* Queue.unbounded<{
    readonly url: string;
    readonly answer: (body: BodyInit) => void;
  }>();
  const answer: Answer = (_request, url) =>
    Effect.promise(
      () =>
        new Promise((resolve) => {
          Queue.offerUnsafe(asked, {
            url,
            answer: (body) => resolve(new Response(body)),
          });
        }),
    );
  return { asked, answer };
});

describe("the HttpClient of a Worker over a request port", () => {
  it.effect(
    "sends the request headers and gives the status and the headers of the answer, a repeated header joined",
    () =>
      Effect.gen(function* () {
        const seen: HttpClientRequest.HttpClientRequest[] = [];
        const { client } = yield* portClient((request) => {
          seen.push(request);
          return Effect.succeed(
            new Response("Too many", {
              status: 429,
              headers: [
                ["Retry-After", "3"],
                ["Backoff", "5"],
                ["Last-Modified-Version", "7"],
                ["Link", "<a>"],
                ["Link", "<b>"],
              ],
            }),
          );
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
        expect(
          seen.map(({ url, method, headers }) => ({ url, method, headers })),
        ).toEqual([
          {
            url: "https://api.zotero.org/users/1/items?since=4",
            method: "GET",
            headers: {
              "zotero-api-key": KEY,
              "if-modified-since-version": "4",
            },
          },
        ]);
        expect(response.status).toBe(429);
        expect(response.headers).toMatchObject({
          "retry-after": "3",
          backoff: "5",
          "last-modified-version": "7",
          link: "<a>, <b>",
        });
        const body = yield* response.text;
        expect(body).toBe("Too many");
      }).pipe(Effect.scoped),
  );

  it.effect("moves the body of an answer to the Worker, not a copy", () =>
    Effect.gen(function* () {
      const { client, sent } = yield* portClient(() =>
        Effect.succeed(new Response('[{"key":"ABCD2345"}]')),
      );
      const response = yield* client.get(
        "https://api.zotero.org/users/1/items",
      );
      const json = yield* response.json;
      expect(json).toEqual([{ key: "ABCD2345" }]);
      const [answer] = sent as { readonly body: ArrayBuffer }[];
      expect(answer!.body.detached).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "fails with a TransportError that carries only the name of the failure across the port",
    () =>
      Effect.gen(function* () {
        const { client, sent } = yield* portClient((request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new TypeError(`net::ERR_FAILED ${URL_WITH_KEY}`),
              }),
            }),
          ),
        );
        const failure = yield* Effect.flip(client.get(URL_WITH_KEY));
        expect(failure.reason._tag).toBe("TransportError");
        expect(failure.reason.cause).toMatchObject({ name: "TypeError" });
        expect(sent).toEqual([{ _tag: "failed", id: 0, name: "TypeError" }]);
        expect(String(failure.reason.cause)).not.toContain(KEY);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "drops the answer of a request that the Worker gave up in the window, so its body does not cross the port",
    () =>
      Effect.gen(function* () {
        const { asked, answer } = yield* held;
        const { client, cancelled, sent } = yield* portClient(answer);
        const first = yield* Effect.forkChild(
          client.get("https://api.zotero.org/first"),
          { startImmediately: true },
        );
        const request = yield* Queue.take(asked);
        yield* Fiber.interrupt(first);
        yield* Effect.promise(() => cancelled(1));
        request.answer("given up");
        const second = yield* Effect.forkChild(
          Effect.flatMap(
            client.get("https://api.zotero.org/second"),
            (response) => response.text,
          ),
          { startImmediately: true },
        );
        const next = yield* Queue.take(asked);
        next.answer(next.url);
        const answered = yield* Fiber.join(second);
        expect(answered).toBe("https://api.zotero.org/second");
        expect(sent[0]).toEqual({ _tag: "ended", id: 0 });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps a request that the Worker gave up among the 4 until the window reports its end",
    () =>
      Effect.gen(function* () {
        const { asked, answer } = yield* held;
        const { client, cancelled } = yield* portClient(answer);
        const fibers = yield* Effect.forEach(
          [1, 2, 3, 4],
          (n) =>
            Effect.forkChild(client.get(`https://api.zotero.org/${n}`), {
              startImmediately: true,
            }),
          { concurrency: 1 },
        );
        const requests = yield* Effect.forEach(
          fibers,
          () => Queue.take(asked),
          {
            concurrency: 1,
          },
        );
        yield* Effect.forEach(fibers, (fiber) => Fiber.interrupt(fiber), {
          concurrency: 1,
        });
        const after = yield* Effect.forkChild(
          Effect.flatMap(
            client.get("https://api.zotero.org/after"),
            (response) => response.text,
          ),
          { startImmediately: true },
        );
        yield* Effect.promise(() => cancelled(4));
        yield* TestClock.withLive(Effect.sleep(Duration.millis(20)));
        const waiting = yield* Queue.size(asked);
        expect(waiting).toBe(0);
        requests[0]!.answer("1");
        const next = yield* Queue.take(asked);
        expect(next.url).toBe("https://api.zotero.org/after");
        next.answer("after");
        const answered = yield* Fiber.join(after);
        expect(answered).toBe("after");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "closes the port at unload and posts nothing when a request in flight ends later",
    () =>
      Effect.gen(function* () {
        const { asked, answer } = yield* held;
        const { port1, port2 } = new MessageChannel();
        const { host, sent } = hostPort(port1);
        const scope = yield* Scope.make();
        yield* Layer.build(
          layerHostHttpPort(host, windowClient(answer), ["test"]),
        ).pipe(Scope.provide(scope));
        port2.postMessage({
          _tag: "request",
          id: 0,
          url: "https://api.zotero.org/unload",
          method: "GET",
          headers: {},
        });
        const request = yield* Queue.take(asked);
        yield* Scope.close(scope, Exit.void);
        expect(port1.onmessage).toBeNull();
        request.answer("late");
        yield* TestClock.withLive(Effect.sleep(Duration.millis(20)));
        expect(sent).toEqual([]);
        port2.close();
      }),
  );

  it.effect(
    "removes the listener of the Worker side and closes its port at unload",
    () =>
      Effect.gen(function* () {
        const { port1, port2 } = new MessageChannel();
        let closed = false;
        const worker: HttpMessagePort = {
          set onmessage(receive: HttpMessagePort["onmessage"]) {
            port2.onmessage = receive;
          },
          get onmessage() {
            return port2.onmessage;
          },
          postMessage: (message, transfer) =>
            port2.postMessage(message, transfer),
          close: () => {
            closed = true;
            port2.close();
          },
        };
        const scope = yield* Scope.make();
        yield* Layer.build(
          layerPortHttpClient(worker, { concurrency: 4 }),
        ).pipe(Scope.provide(scope));
        expect(port2.onmessage).not.toBeNull();
        yield* Scope.close(scope, Exit.void);
        expect(port2.onmessage).toBeNull();
        expect(closed).toBe(true);
        port1.close();
      }),
  );
});
