import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Logger, Redacted, References } from "effect";
import { TestClock } from "effect/testing";
import { inspect } from "node:util";

import type { WebApiFetch } from "./api-client.ts";
import { decodeAnswer, makeWebApiClient } from "./api-client.ts";

const KEY = "made-up-web-api-key-4Lm8Rt2";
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

/** The value in each form that code can log, inspect or serialize. */
function renderings(value: unknown): Record<string, string> {
  return {
    String: String(value),
    JSON: JSON.stringify(value) ?? "",
    inspect: inspect(value, SHOW),
    graph: reachableStrings(value).join("\n"),
  };
}

function leaks(forms: Record<string, string>): string[] {
  return Object.entries(forms)
    .filter(([, form]) => form.includes(KEY))
    .map(([name]) => name);
}

function zoteroWith(answer: () => Response | Promise<Response>) {
  const sentKeys: (string | null)[] = [];
  const fetch: WebApiFetch = async (url, init) => {
    sentKeys.push(new Request(url, init).headers.get("zotero-api-key"));
    return answer();
  };
  return { sentKeys, fetch };
}

const json = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });

function failingBody(headers: Record<string, string>): Response {
  return new Response(
    new ReadableStream({
      start: (controller) =>
        controller.enqueue(new TextEncoder().encode('{"AAAAAAAA":')),
      pull: (controller) => controller.error(new TypeError("terminated")),
    }),
    {
      status: 200,
      headers: { "content-type": "application/json", ...headers },
    },
  );
}

const params = { libraryType: "users", libraryID: 5 } as const;

const readItems = (fetch: WebApiFetch) =>
  Effect.flatMap(
    makeWebApiClient({ apiKey: Redacted.make(KEY), fetch }),
    (client) =>
      client.read({
        path: "/users/5/items",
        send: (api) =>
          api.items({
            params,
            query: { itemKey: "AAAAAAAA", limit: 1, includeTrashed: 1 },
            responseMode: "response-only",
          }),
        decode: decodeAnswer.items,
      }),
  );

const readVersions = (fetch: WebApiFetch) =>
  Effect.flatMap(
    makeWebApiClient({ apiKey: Redacted.make(KEY), fetch }),
    (client) =>
      client.readVersions({
        path: "/users/5/items/top",
        send: (api) =>
          api.topItemVersions({
            params,
            query: { format: "versions", since: 0 },
            responseMode: "response-only",
          }),
        decode: decodeAnswer.topItemVersions,
        pages: { pageBytes: 1024, begin() {}, append() {} },
      }),
  );

/**
 * Runs a read to its end under the test clock, logs its failure the way a
 * caller can, and checks the exit and every log record for the key.
 */
const failsWithoutKey = <A, E>(read: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const records: unknown[] = [];
    const logger = Logger.make((options) => {
      records.push({
        message: options.message,
        cause: options.cause,
        annotations: options.fiber.getRef(References.CurrentLogAnnotations),
        simple: Logger.formatSimple.log(options),
        json: Logger.formatJson.log(options),
        structured: Logger.formatStructured.log(options),
      });
    });
    const fiber = yield* read.pipe(
      Effect.tapCause((cause) =>
        Effect.gen(function* () {
          yield* Effect.logDebug("read failed", cause);
          yield* Effect.logError(Cause.squash(cause));
        }),
      ),
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "Trace"),
      Effect.forkChild,
    );
    let exit = fiber.pollUnsafe();
    while (exit === undefined) {
      yield* TestClock.adjust("1 minute");
      yield* Effect.yieldNow;
      exit = fiber.pollUnsafe();
    }
    expect(Exit.isFailure(exit)).toBe(true);
    const forms = renderings(exit);
    if (Exit.isFailure(exit)) {
      forms["Cause.pretty"] = Cause.pretty(exit.cause);
      Object.assign(forms, renderings(Cause.squash(exit.cause)));
    }
    expect(leaks(forms)).toEqual([]);
    expect(records.length).toBeGreaterThan(0);
    expect(leaks(renderings(records))).toEqual([]);
    return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  });

describe("a failed Web API read keeps the API key out of its failure and its logs", () => {
  it.effect("a network error, after its retries", () => {
    const zotero = zoteroWith(() =>
      Promise.reject(new TypeError("fetch failed")),
    );
    return Effect.map(failsWithoutKey(readItems(zotero.fetch)), (error) => {
      expect(zotero.sentKeys).toEqual([KEY, KEY, KEY]);
      expect(error).toMatchObject({ _tag: "WebApiNetworkError" });
    });
  });

  it.effect("an answer of 500, after its retries", () => {
    const zotero = zoteroWith(() => new Response("", { status: 500 }));
    return Effect.map(failsWithoutKey(readItems(zotero.fetch)), (error) => {
      expect(zotero.sentKeys).toEqual([KEY, KEY, KEY]);
      expect(error).toMatchObject({ _tag: "WebApiProtocolError", status: 500 });
    });
  });

  it.effect("a refusal", () => {
    const zotero = zoteroWith(() => new Response("Forbidden", { status: 403 }));
    return Effect.map(failsWithoutKey(readItems(zotero.fetch)), (error) => {
      expect(zotero.sentKeys).toEqual([KEY]);
      expect(error).toMatchObject({ _tag: "WebApiNoAccess" });
    });
  });

  it.effect(
    "a body that is not JSON, and a body that the contract refuses",
    () =>
      Effect.gen(function* () {
        for (const body of ["[{", '[{"key":""}]']) {
          const zotero = zoteroWith(() =>
            json(body, { "last-modified-version": "7", "total-results": "1" }),
          );
          const error = yield* failsWithoutKey(readItems(zotero.fetch));
          expect(zotero.sentKeys).toEqual([KEY]);
          expect(error).toMatchObject({
            _tag: "WebApiProtocolError",
            reason: "body",
          });
        }
      }),
  );

  it.effect("a version map that is not a version map", () => {
    const zotero = zoteroWith(() =>
      json('{"AAAAAAAA":"7"}', { "last-modified-version": "7" }),
    );
    return Effect.map(failsWithoutKey(readVersions(zotero.fetch)), (error) => {
      expect(zotero.sentKeys).toEqual([KEY]);
      expect(error).toMatchObject({
        _tag: "WebApiProtocolError",
        reason: "body",
      });
    });
  });

  it.effect(
    "a streamed version map that fails part way, after its retries",
    () => {
      const zotero = zoteroWith(() =>
        failingBody({ "last-modified-version": "7" }),
      );
      return Effect.map(
        failsWithoutKey(readVersions(zotero.fetch)),
        (error) => {
          expect(zotero.sentKeys).toEqual([KEY, KEY, KEY]);
          expect(error).toMatchObject({ _tag: "WebApiNetworkError" });
        },
      );
    },
  );
});
