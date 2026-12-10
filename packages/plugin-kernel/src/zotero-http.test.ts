import { it } from "@effect/vitest";
import {
  Cause,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Redacted,
} from "effect";
import { inspect } from "node:util";
import { afterAll, describe, expect } from "vitest";

import { fakeFetchClient } from "./__fixtures__/fake-fetch.ts";
import { captureLogRecords } from "./__fixtures__/log-capture.ts";
import {
  exchangeWithZotero,
  isTransportAbort,
  sendToZotero,
  withZoteroHeaders,
} from "./zotero-http.ts";

const KEY = "made-up-write-key-7Qx2Vb9";

const runtime = ManagedRuntime.make(Layer.empty);
afterAll(() => runtime.dispose());

function zoteroWith(answer: (signal: AbortSignal) => Promise<Response>) {
  const sentKeys: (string | null)[] = [];
  const http = withZoteroHeaders(
    fakeFetchClient(async (_url, init) => {
      sentKeys.push(new Headers(init?.headers).get("zotero-api-key"));
      return answer(init!.signal!);
    }),
  );
  return { http, sentKeys };
}

const request = {
  port: 23119,
  path: "/api/users/0/items",
  method: "POST",
  body: "[]",
  apiKey: Redacted.make(KEY),
} as const;

function never(signal: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => {
      reject(new DOMException("The operation was aborted", "AbortError"));
    });
  });
}

function failingBody(): Response {
  return new Response(
    new ReadableStream({
      pull: (controller) => controller.error(new TypeError("terminated")),
    }),
    { status: 200 },
  );
}

const SHOW = { depth: Infinity, showHidden: true, getters: true } as const;

/** Every string that a walk over the own properties of a value reaches. */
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

/** The value in each form that code can log, inspect, serialize or send. */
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

/** Runs an exchange, logs its failure at each level, and keeps the records. */
const exchange = Effect.fnUntraced(function* <A, E>(
  effect: Effect.Effect<A, E>,
) {
  using logs = captureLogRecords("trace");
  const exit = yield* effect.pipe(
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
  );
  expect(leaks(exitRenderings(exit))).toEqual([]);
  expect(logs.records.length).toBeGreaterThan(0);
  expect(leaks(renderings(logs.records))).toEqual([]);
  return exit;
});

describe("exchangeWithZotero keeps the write key out of its failures", () => {
  it.live("a network error", () =>
    Effect.gen(function* () {
      const { http, sentKeys } = zoteroWith(() =>
        Promise.reject(
          new TypeError("fetch failed", {
            cause: Object.assign(new Error("connect ECONNREFUSED"), {
              code: "ECONNREFUSED",
            }),
          }),
        ),
      );

      const exit = yield* exchange(exchangeWithZotero(http, request));

      expect(sentKeys).toEqual([KEY]);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.live("a body that fails to decode", () =>
    Effect.gen(function* () {
      const { http, sentKeys } = zoteroWith(() =>
        Promise.resolve(failingBody()),
      );

      const exit = yield* exchange(exchangeWithZotero(http, request));

      expect(sentKeys).toEqual([KEY]);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.live("a timeout", () =>
    Effect.gen(function* () {
      const { http, sentKeys } = zoteroWith(never);

      const exit = yield* exchange(
        Effect.timeout(exchangeWithZotero(http, request), "20 millis"),
      );

      expect(sentKeys).toEqual([KEY]);
      expect(Exit.isFailure(exit)).toBe(true);
    }),
  );

  it.live("an interrupt", () =>
    Effect.gen(function* () {
      const { http, sentKeys } = zoteroWith(never);

      const exit = yield* exchange(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            exchangeWithZotero(http, request),
          );
          yield* Effect.sleep("20 millis");
          yield* Fiber.interrupt(fiber);
          return yield* Fiber.join(fiber);
        }),
      );

      expect(sentKeys).toEqual([KEY]);
      expect(Exit.hasInterrupts(exit)).toBe(true);
    }),
  );

  it.live("a non-2xx status, which answers rather than fails", () =>
    Effect.gen(function* () {
      const { http, sentKeys } = zoteroWith(() =>
        Promise.resolve(new Response("Forbidden", { status: 403 })),
      );

      const exit = yield* Effect.exit(exchangeWithZotero(http, request));

      expect(sentKeys).toEqual([KEY]);
      expect(Exit.isSuccess(exit) && exit.value.status).toBe(403);
      expect(leaks(exitRenderings(exit))).toEqual([]);
    }),
  );

  it.live("an abort of the transport, which still reads as an abort", () =>
    Effect.gen(function* () {
      const { http } = zoteroWith(() =>
        Promise.reject(new DOMException("aborted", "AbortError")),
      );

      const exit = yield* exchange(exchangeWithZotero(http, request));

      expect(
        Exit.isFailure(exit) && isTransportAbort(Cause.squash(exit.cause)),
      ).toBe(true);
    }),
  );
});

describe("sendToZotero keeps the write key out of its rejection", () => {
  it.live("a network error", () =>
    Effect.gen(function* () {
      const { http, sentKeys } = zoteroWith(() =>
        Promise.reject(new TypeError("fetch failed")),
      );

      const rejection = yield* Effect.promise(() =>
        sendToZotero(runtime, http, request).then(
          () => undefined,
          (error: unknown) => error,
        ),
      );

      expect(sentKeys).toEqual([KEY]);
      expect(rejection).toBeInstanceOf(TypeError);
      expect(leaks(renderings(rejection))).toEqual([]);
    }),
  );

  it.live("a body that fails to decode", () =>
    Effect.gen(function* () {
      const { http } = zoteroWith(() => Promise.resolve(failingBody()));

      const rejection = yield* Effect.promise(() =>
        sendToZotero(runtime, http, request).then(
          () => undefined,
          (error: unknown) => error,
        ),
      );

      expect(rejection).toBeInstanceOf(TypeError);
      expect(leaks(renderings(rejection))).toEqual([]);
    }),
  );
});
