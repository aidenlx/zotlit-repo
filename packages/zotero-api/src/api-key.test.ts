import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Logger, References, Stream } from "effect";
import type { HttpClient } from "effect/http";
import {
  FetchHttpClient,
  HttpClientError,
  HttpClient as Client,
  HttpClientRequest,
} from "effect/http";
import { TestClock } from "effect/testing";
import { inspect } from "node:util";

import { memorySocket } from "./__fixtures__/memory-socket.ts";
import {
  localOrigin,
  makeClient,
  WEB_API_ORIGIN,
  ZoteroLocalApi,
  ZoteroWebApi,
} from "./index.ts";

const KEY = "made-up-api-key-7Qx2Vb9";

const withKey = (client: HttpClient.HttpClient) =>
  Client.mapRequest(
    client,
    HttpClientRequest.setHeaders({ "Zotero-API-Key": KEY }),
  );

function zoteroWith(answer: (signal: AbortSignal) => Promise<Response>) {
  const sentKeys: (string | null)[] = [];
  const request = Promise.withResolvers<void>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    sentKeys.push(new Request(input, init).headers.get("zotero-api-key"));
    request.resolve();
    return answer(init!.signal!);
  };
  const run = <A, E, R>(program: Effect.Effect<A, E, R>) =>
    program.pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
    );
  return { sentKeys, sent: Effect.promise(() => request.promise), run };
}

const localItem = Effect.gen(function* () {
  const client = yield* makeClient(ZoteroLocalApi, {
    baseUrl: localOrigin(23119),
    transformClient: withKey,
  });
  return yield* client.localRead.item({
    params: { libraryType: "users", libraryID: 0, itemKey: "AAAAAAAA" },
    headers: { "zotero-server-id": "zotlitserver" },
  });
});

function never(signal: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted", "AbortError"));
    });
  });
}

function failingBody(headers: Record<string, string> = {}): Response {
  return new Response(
    new ReadableStream({
      pull: (controller) => controller.error(new TypeError("terminated")),
    }),
    {
      status: 200,
      headers: { "content-type": "application/json", ...headers },
    },
  );
}

const SHOW = { depth: Infinity, showHidden: true, getters: true } as const;

function reachableStrings(root: unknown): string[] {
  const strings: string[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      strings.push(value);
      return;
    }
    if (
      (typeof value !== "object" && typeof value !== "function") ||
      value === null
    )
      return;
    if (seen.has(value)) return;
    seen.add(value);
    if (value instanceof Map || value instanceof Set)
      for (const entry of value) visit(entry);
    if (value instanceof Headers) for (const entry of value) visit(entry);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor && "value" in descriptor) visit(descriptor.value);
    }
  };
  visit(root);
  return strings;
}

function causeChain(value: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = value;
  while (
    typeof current === "object" &&
    current !== null &&
    !chain.includes(current)
  ) {
    chain.push(current);
    current = "cause" in current ? current.cause : undefined;
  }
  return chain;
}

function renderings(value: unknown): Record<string, string> {
  const forms: Record<string, string> = {
    String: String(value),
    JSON: JSON.stringify(value) ?? "",
    inspect: inspect(value, SHOW),
    graph: reachableStrings(value).join("\n"),
    causes: causeChain(value)
      .map((cause) => `${String(cause)}\n${inspect(cause, SHOW)}`)
      .join("\n"),
  };
  try {
    forms["structuredClone"] = inspect(structuredClone(value), SHOW);
  } catch (error) {
    forms["structuredClone"] = String(error);
  }
  return forms;
}

function exitRenderings<A, E>(exit: Exit.Exit<A, E>): Record<string, string> {
  const forms = renderings(exit);
  if (Exit.isFailure(exit)) {
    forms["Cause.pretty"] = Cause.pretty(exit.cause);
    for (const [name, form] of Object.entries(
      renderings(Cause.squash(exit.cause)),
    ))
      forms[`squash ${name}`] = form;
  }
  return forms;
}

function leaks(forms: Record<string, string>): string[] {
  return Object.entries(forms)
    .filter(([, form]) => form.includes(KEY))
    .map(([name]) => name);
}

function captureLogs() {
  const records: unknown[] = [];
  const logger = Logger.make((options) => {
    records.push({
      message: options.message,
      cause: options.cause,
      annotations: options.fiber.getRef(References.CurrentLogAnnotations),
      simple: Logger.formatSimple.log(options),
      logfmt: Logger.formatLogFmt.log(options),
      json: Logger.formatJson.log(options),
      structured: Logger.formatStructured.log(options),
    });
  });
  return { records, layer: Logger.layer([logger]) };
}

const exchange = <A, E, R>(effect: Effect.Effect<A, E, R>) => {
  const logs = captureLogs();
  return effect.pipe(
    Effect.tapCause((cause) =>
      Effect.gen(function* () {
        const error = Cause.squash(cause);
        yield* Effect.logTrace("exchange failed").pipe(
          Effect.annotateLogs({ cause }),
        );
        yield* Effect.logDebug("exchange failed", cause);
        yield* Effect.logError(error).pipe(Effect.annotateLogs({ error }));
        yield* Effect.logFatal(cause);
      }),
    ),
    Effect.exit,
    Effect.provide(logs.layer),
    Effect.provideService(References.MinimumLogLevel, "Trace"),
    Effect.map((exit) => {
      expect(leaks(exitRenderings(exit))).toEqual([]);
      expect(logs.records.length).toBeGreaterThan(0);
      expect(leaks(renderings(logs.records))).toEqual([]);
      return exit;
    }),
  );
};

const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;

describe("a failed call through makeClient keeps the API key out of its failure", () => {
  it.effect("a network error, which stays a TransportError", () => {
    const zotero = zoteroWith(() =>
      Promise.reject(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          }),
        }),
      ),
    );
    return zotero.run(exchange(localItem)).pipe(
      Effect.map((exit) => {
        expect(zotero.sentKeys).toEqual([KEY]);
        const error = failureOf(exit);
        expect(
          HttpClientError.isHttpClientError(error) && error.reason._tag,
        ).toBe("TransportError");
      }),
    );
  });

  it.effect("a body that fails to decode, which keeps its status", () => {
    const zotero = zoteroWith(() => Promise.resolve(failingBody()));
    return zotero.run(exchange(localItem)).pipe(
      Effect.map((exit) => {
        expect(zotero.sentKeys).toEqual([KEY]);
        const error = failureOf(exit);
        expect(
          HttpClientError.isHttpClientError(error) && [
            error.reason._tag,
            error.response?.status,
          ],
        ).toEqual(["DecodeError", 200]);
      }),
    );
  });

  it.effect("a timeout", () => {
    const zotero = zoteroWith(never);
    return zotero
      .run(
        exchange(
          Effect.gen(function* () {
            const fiber = yield* Effect.forkChild(
              Effect.timeout(localItem, "20 millis"),
            );
            yield* zotero.sent;
            yield* TestClock.adjust("20 millis");
            return yield* Fiber.join(fiber);
          }),
        ),
      )
      .pipe(
        Effect.map((exit) => {
          expect(zotero.sentKeys).toEqual([KEY]);
          expect(Cause.isTimeoutError(failureOf(exit))).toBe(true);
        }),
      );
  });

  it.effect("an interrupt", () => {
    const zotero = zoteroWith(never);
    return zotero
      .run(
        exchange(
          Effect.gen(function* () {
            const fiber = yield* Effect.forkChild(localItem);
            yield* zotero.sent;
            yield* Fiber.interrupt(fiber);
            return yield* Fiber.join(fiber);
          }),
        ),
      )
      .pipe(
        Effect.map((exit) => {
          expect(zotero.sentKeys).toEqual([KEY]);
          expect(Exit.hasInterrupts(exit)).toBe(true);
        }),
      );
  });

  it.effect("a status the contract declares, which stays its refusal", () => {
    const zotero = zoteroWith(() =>
      Promise.resolve(new Response("Not found", { status: 404 })),
    );
    return zotero.run(exchange(localItem)).pipe(
      Effect.map((exit) => {
        expect(zotero.sentKeys).toEqual([KEY]);
        expect(failureOf(exit)).toEqual({
          _tag: "NotFound",
          text: "Not found",
        });
      }),
    );
  });

  it.effect(
    "a status the contract does not declare, which keeps its status",
    () => {
      const zotero = zoteroWith(() =>
        Promise.resolve(new Response("Teapot", { status: 418 })),
      );
      return zotero.run(exchange(localItem)).pipe(
        Effect.map((exit) => {
          expect(zotero.sentKeys).toEqual([KEY]);
          const error = failureOf(exit);
          expect(
            HttpClientError.isHttpClientError(error) && [
              error.reason._tag,
              error.response?.status,
            ],
          ).toEqual(["DecodeError", 418]);
        }),
      );
    },
  );

  it.effect("an abort of the transport, which still reads as an abort", () => {
    const zotero = zoteroWith(() =>
      Promise.reject(new DOMException("aborted", "AbortError")),
    );
    return zotero.run(exchange(localItem)).pipe(
      Effect.map((exit) => {
        const error = failureOf(exit);
        expect(
          HttpClientError.isHttpClientError(error) &&
            error.cause instanceof Error &&
            error.cause.name,
        ).toBe("AbortError");
      }),
    );
  });

  it.effect("a streamed Web API body that fails part way", () => {
    const zotero = zoteroWith(() =>
      Promise.resolve(failingBody({ "last-modified-version": "7" })),
    );
    return zotero
      .run(
        exchange(
          Effect.gen(function* () {
            const { webApi } = yield* makeClient(ZoteroWebApi, {
              baseUrl: WEB_API_ORIGIN,
              transformClient: withKey,
            });
            const top = yield* webApi.topItemVersions({
              params: { libraryType: "users", libraryID: 5 },
              query: { format: "versions", since: 0 },
            });
            return yield* Stream.runCollect(top.body);
          }),
        ),
      )
      .pipe(
        Effect.map((exit) => {
          expect(zotero.sentKeys).toEqual([KEY]);
          const error = failureOf(exit);
          expect(
            HttpClientError.isHttpClientError(error) && error.reason._tag,
          ).toBe("DecodeError");
        }),
      );
  });
});

describe("a stream event keeps the API key out of its decoded value and its failure", () => {
  const created = (topics: unknown) =>
    JSON.stringify({
      event: "subscriptionsCreated",
      subscriptions: [{ apiKey: KEY, topics }],
      errors: [
        {
          apiKey: KEY,
          topic: "/groups/1",
          error: "Topic is not valid for provided API key",
        },
      ],
    });

  it.effect("a subscriptionsCreated that decodes", () => {
    const server = memorySocket();
    return server.connect(({ events }) =>
      Effect.gen(function* () {
        server.receive(created(["/users/1"]));
        const decoded = yield* Stream.runCollect(Stream.take(events, 1));
        expect(decoded).toHaveLength(1);
        expect(leaks(renderings(decoded))).toEqual([]);
      }),
    );
  });

  it.effect("a subscriptionsCreated that fails to decode", () => {
    const server = memorySocket();
    return server.connect(({ events }) =>
      exchange(
        Effect.gen(function* () {
          server.receive(created("not a list"));
          return yield* Stream.runDrain(events);
        }),
      ).pipe(
        Effect.map((exit) =>
          expect(failureOf(exit)).toMatchObject({
            _tag: "InvalidStreamEvent",
            event: "subscriptionsCreated",
          }),
        ),
      ),
    );
  });
});
