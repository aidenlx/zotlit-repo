import type { NativeHttpAnswer, NativeHttpRequest } from "#platform.ts";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { afterEach, describe, expect, vi } from "vitest";

import { resetMockPlatform, setMockPlatform } from "#__mocks__/obsidian.ts";
import { layerPhoneHttpClient } from "#http-client-phone.ts";

const URL = "https://example.com/file";

type Answers = (request: NativeHttpRequest) => Promise<NativeHttpAnswer>;

const phone = (request: Answers, isPluginAvailable = () => true) =>
  Layer.unwrap(
    Effect.acquireRelease(
      Effect.sync(() => {
        vi.stubGlobal("Capacitor", {
          isPluginAvailable,
          Plugins: { CapacitorHttp: { request } },
        });
      }),
      () => Effect.sync(() => vi.unstubAllGlobals()),
    ).pipe(Effect.as(layerPhoneHttpClient)),
  );

const answering = (answer: Partial<NativeHttpAnswer>) =>
  vi.fn<Answers>(() =>
    Promise.resolve({ status: 200, headers: {}, data: "", ...answer }),
  );

const JSON_TYPE = { "Content-Type": "application/json; charset=utf-8" };

afterEach(resetMockPlatform);

describe("layerPhoneHttpClient", () => {
  it.effect("sends through requestUrl when the app has no CapacitorHttp", () =>
    Effect.gen(function* () {
      const request = answering({});
      const error = yield* Effect.flip(HttpClient.get(URL)).pipe(
        Effect.provide(phone(request, () => false)),
      );
      expect(request).not.toHaveBeenCalled();
      expect(String(error.reason.cause)).toContain("requestUrl");
    }),
  );

  it.effect.each<[string, Partial<NativeHttpAnswer>, string]>([
    [
      "JSON that the plugin parsed",
      { headers: JSON_TYPE, data: [{ title: "é", version: 3 }] },
      '[{"title":"é","version":3}]',
    ],
    [
      "a JSON answer that the plugin could not parse",
      { headers: JSON_TYPE, data: "Not found" },
      "Not found",
    ],
    [
      "an error text of Android, which is not base64",
      { status: 404, error: true, data: "Not found" },
      "Not found",
    ],
    [
      "base64 with the line breaks of Android",
      { data: `${btoa("a".repeat(57))}\n${btoa("b")}\n` },
      `${"a".repeat(57)}b`,
    ],
  ])("reads %s", ([, answer, text]) =>
    Effect.gen(function* () {
      const response = yield* HttpClient.get(URL);
      const read = yield* response.text;
      expect(read).toBe(text);
    }).pipe(Effect.provide(phone(answering(answer)))),
  );

  it.effect("sends the body as text, and limits a silence to 60 s", () => {
    const request = answering({});
    return Effect.gen(function* () {
      yield* HttpClient.execute(
        HttpClientRequest.post(URL).pipe(
          HttpClientRequest.setHeader("Zotero-API-Key", "k"),
          HttpClientRequest.bodyText('[{"a":"é"}]', "application/json"),
        ),
      );
      expect(request.mock.calls[0]![0]).toMatchObject({
        url: URL,
        method: "POST",
        headers: { "zotero-api-key": "k", "content-type": "application/json" },
        data: '[{"a":"é"}]',
        connectTimeout: 60_000,
        readTimeout: 60_000,
      });
    }).pipe(Effect.provide(phone(request)));
  });

  it.effect.each([
    [
      "follows a redirect on Android only for a caller that asks for it",
      { isAndroidApp: true },
      [true, false],
    ],
    [
      "lets iOS follow each redirect, as it opens a connection for each request that does not",
      { isIosApp: true },
      [false, false],
    ],
  ] as const)("%s", ([, platform, disabled]) => {
    setMockPlatform(platform);
    const request = answering({});
    return Effect.gen(function* () {
      yield* HttpClient.get(URL);
      yield* HttpClient.get(URL).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "follow",
        }),
      );
      expect(request.mock.calls.map(([sent]) => sent.disableRedirects)).toEqual(
        disabled,
      );
    }).pipe(Effect.provide(phone(request)));
  });

  it.effect("fails as a lost network when the time limit ends a request", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(HttpClient.get(URL));
      expect(error.reason).toMatchObject({
        _tag: "TransportError",
        cause: { code: "SocketTimeoutException" },
      });
    }).pipe(
      Effect.provide(
        phone(() =>
          Promise.reject(
            Object.assign(new Error("timeout"), {
              code: "SocketTimeoutException",
            }),
          ),
        ),
      ),
    ),
  );

  const headLost = (get: Partial<NativeHttpAnswer>) =>
    vi.fn<Answers>((sent) =>
      sent.method === "HEAD"
        ? Promise.reject(
            Object.assign(new Error(URL), { code: "FileNotFoundException" }),
          )
        : answering(get)(sent),
    );

  it.effect("gives the status that Android drops from a refused HEAD", () => {
    const request = headLost({ status: 410, error: true });
    return Effect.gen(function* () {
      const response = yield* HttpClient.head(URL);
      expect(response.status).toBe(410);
      expect(request.mock.calls[1]![0].headers).toMatchObject({
        range: "bytes=0-0",
      });
    }).pipe(Effect.provide(phone(request)));
  });

  it.effect(
    "keeps the failure of a refused HEAD when the server answers the GET",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(HttpClient.head(URL));
        expect(error.reason).toMatchObject({
          _tag: "TransportError",
          cause: { code: "FileNotFoundException" },
        });
      }).pipe(Effect.provide(phone(headLost({ status: 206, data: "QQ==" })))),
  );
});
