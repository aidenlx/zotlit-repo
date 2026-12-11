import type { Cause } from "effect";
import { Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { withLogCategory } from "#worker/effect-log-category.ts";

const NULL_BODY_STATUS: ReadonlySet<number> = new Set([
  101, 103, 204, 205, 304,
]);

const Headers = Schema.Record(Schema.String, Schema.String);

export const HttpPortRequestSchema = Schema.Struct({
  id: Schema.Int,
  url: Schema.String,
  method: Schema.String,
  headers: Headers,
});
export type HttpPortRequest = typeof HttpPortRequestSchema.Type;

export const HttpPortAnswerSchema = Schema.Union([
  Schema.TaggedStruct("answer", {
    id: Schema.Int,
    status: Schema.Int,
    headers: Headers,
    body: Schema.instanceOf(ArrayBuffer),
  }),
  Schema.TaggedStruct("failed", { id: Schema.Int, name: Schema.String }),
]);
export type HttpPortAnswer = typeof HttpPortAnswerSchema.Type;

export interface HttpPortSendResponse {
  readonly status: number;
  /** Obsidian on desktop gives Electron's headers, where a repeated header is an array. */
  readonly headers: Readonly<Record<string, string | readonly string[]>>;
  readonly arrayBuffer: ArrayBuffer;
}

/** Obsidian's `requestUrl` has this shape. */
export type HttpPortSend = (request: {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly throw: false;
}) => Promise<HttpPortSendResponse>;

export interface HttpMessagePort {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
  close(): void;
}

export function webResponse(
  status: number,
  headers: Readonly<Record<string, string>>,
  body: ArrayBuffer,
): Response {
  return new Response(NULL_BODY_STATUS.has(status) ? null : body, {
    status,
    headers,
  });
}

export function sentHeaders(
  request: HttpClientRequest.HttpClientRequest,
): Record<string, string> {
  const { "content-length": _length, ...headers } = request.headers;
  return headers;
}

const transportError = (
  request: HttpClientRequest.HttpClientRequest,
  cause: unknown,
) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, cause }),
  });

const decodeAnswer = Schema.decodeUnknownOption(HttpPortAnswerSchema);

/**
 * An HttpClient of a Worker that sends each request through `port` to the
 * window that serves it with `layerHostHttpPort`. A request crosses with no
 * body, and an interrupted request drops its answer.
 */
export const layerPortHttpClient = (
  port: HttpMessagePort,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const waiting = new Map<number, (answer: HttpPortAnswer) => void>();
      let next = 0;
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          port.onmessage = ({ data }: MessageEvent) => {
            const answer = Option.getOrUndefined(decodeAnswer(data));
            if (!answer) return;
            const resume = waiting.get(answer.id);
            waiting.delete(answer.id);
            resume?.(answer);
          };
        }),
        () =>
          Effect.sync(() => {
            port.onmessage = null;
            port.close();
          }),
      );
      return HttpClient.make((request, url) => {
        if (request.body._tag !== "Empty")
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.EncodeError({
                request,
                description: `The request port cannot send a ${request.body._tag} body`,
              }),
            }),
          );
        return Effect.callback<
          HttpClientResponse.HttpClientResponse,
          HttpClientError.HttpClientError
        >((resume) => {
          const id = next++;
          waiting.set(id, (answer) =>
            resume(
              answer._tag === "failed"
                ? Effect.fail(
                    transportError(
                      request,
                      Object.assign(
                        new Error("The window could not send the request"),
                        {
                          name: answer.name,
                        },
                      ),
                    ),
                  )
                : Effect.try({
                    try: () =>
                      HttpClientResponse.fromWeb(
                        request,
                        webResponse(answer.status, answer.headers, answer.body),
                      ),
                    catch: (cause) => transportError(request, cause),
                  }),
            ),
          );
          port.postMessage(
            {
              id,
              url: url.href,
              method: request.method,
              headers: sentHeaders(request),
            } satisfies HttpPortRequest,
            [],
          );
          return Effect.sync(() => waiting.delete(id));
        });
      });
    }),
  );

const decodeRequest = Schema.decodeUnknownOption(HttpPortRequestSchema);

const answer = (
  send: HttpPortSend,
  { id, url, method, headers }: HttpPortRequest,
): Effect.Effect<{ message: HttpPortAnswer; transfer: Transferable[] }> =>
  Effect.tryPromise({
    try: () => send({ url, method, headers, throw: false }),
    catch: (cause) => (Error.isError(cause) ? cause.name : typeof cause),
  }).pipe(
    Effect.match({
      onFailure: (name) => ({
        message: { _tag: "failed" as const, id, name },
        transfer: [],
      }),
      onSuccess: (response) => ({
        message: {
          _tag: "answer" as const,
          id,
          status: response.status,
          headers: Object.fromEntries(
            Object.entries(response.headers).map(([name, value]) => [
              name,
              typeof value === "string" ? value : value.join(", "),
            ]),
          ),
          body: response.arrayBuffer,
        },
        transfer: [response.arrayBuffer],
      }),
    }),
  );

/**
 * Serves the requests of `layerPortHttpClient` with `send`, as many at a time
 * as the Worker sends. The body of an answer moves to the Worker, not a copy.
 */
export const layerHostHttpPort = (
  port: HttpMessagePort,
  send: HttpPortSend,
  category: readonly [string, ...string[]],
): Layer.Layer<never> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<unknown, Cause.Done>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          port.onmessage = ({ data }: MessageEvent) => {
            Queue.offerUnsafe(requests, data);
          };
        }),
        () =>
          Effect.sync(() => {
            port.onmessage = null;
            port.close();
          }).pipe(Effect.ensuring(Queue.end(requests))),
      );
      yield* Stream.fromQueue(requests).pipe(
        Stream.mapEffect(
          (data) =>
            Option.match(decodeRequest(data), {
              onNone: () =>
                Effect.logWarning(
                  "Ignored a malformed request of a Worker",
                ).pipe(withLogCategory(...category)),
              onSome: (request) =>
                Effect.map(answer(send, request), ({ message, transfer }) =>
                  port.postMessage(message, transfer),
                ),
            }),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
    }),
  );
