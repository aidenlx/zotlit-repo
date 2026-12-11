import type { Cause } from "effect";
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import { withLogCategory } from "#worker/effect-log-category.ts";

const NULL_BODY_STATUS: ReadonlySet<number> = new Set([
  101, 103, 204, 205, 304,
]);

const Headers = Schema.Record(Schema.String, Schema.String);

export const HttpPortRequestSchema = Schema.Union([
  Schema.TaggedStruct("request", {
    id: Schema.Int,
    url: Schema.String,
    method: Schema.String,
    headers: Headers,
  }),
  Schema.TaggedStruct("cancel", { id: Schema.Int }),
]);
export type HttpPortRequest = typeof HttpPortRequestSchema.Type;

export const HttpPortAnswerSchema = Schema.Union([
  Schema.TaggedStruct("answer", {
    id: Schema.Int,
    status: Schema.Int,
    headers: Headers,
    body: Schema.instanceOf(ArrayBuffer),
  }),
  Schema.TaggedStruct("failed", { id: Schema.Int, name: Schema.String }),
  Schema.TaggedStruct("ended", { id: Schema.Int }),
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

/** The port of a Worker's initial message that `layerHostHttpPort` serves. */
export const RequestPort = Context.Reference<HttpMessagePort | undefined>(
  "zotlit/http-port/RequestPort",
  { defaultValue: () => undefined },
);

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

const listen = (port: HttpMessagePort) =>
  Effect.gen(function* () {
    const messages = yield* Queue.unbounded<unknown, Cause.Done>();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        port.onmessage = ({ data }: MessageEvent) => {
          Queue.offerUnsafe(messages, data);
        };
      }),
      () =>
        Effect.sync(() => {
          port.onmessage = null;
          port.close();
        }).pipe(Effect.ensuring(Queue.end(messages))),
    );
    return messages;
  });

type Ended = Exclude<HttpPortAnswer, { readonly _tag: "ended" }>;

const response = (
  request: HttpClientRequest.HttpClientRequest,
  answer: Ended,
): Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
> =>
  answer._tag === "failed"
    ? Effect.fail(
        transportError(
          request,
          Object.assign(new Error("The window could not send the request"), {
            name: answer.name,
          }),
        ),
      )
    : Effect.try({
        try: () =>
          HttpClientResponse.fromWeb(
            request,
            webResponse(answer.status, answer.headers, answer.body),
          ),
        catch: (cause) => transportError(request, cause),
      });

/**
 * An HttpClient of a Worker that sends each request through `port` to the
 * window that serves it with `layerHostHttpPort`. A request crosses with no
 * body. The window cannot cancel a request, so one that the Worker gives up
 * keeps its place among the `concurrency` until the window reports its end.
 */
export const layerPortHttpClient = (
  port: HttpMessagePort,
  { concurrency }: { readonly concurrency: number },
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const permits = yield* Semaphore.make(concurrency);
      const waiting = new Map<number, Deferred.Deferred<Ended>>();
      let next = 0;
      const answers = yield* listen(port);
      yield* Stream.fromQueue(answers).pipe(
        Stream.runForEach((data) => {
          const answer = Option.getOrUndefined(decodeAnswer(data));
          const done = answer && waiting.get(answer.id);
          if (!answer || !done) return Effect.void;
          waiting.delete(answer.id);
          return Effect.andThen(
            permits.release(1),
            answer._tag === "ended"
              ? Effect.void
              : Deferred.succeed(done, answer),
          );
        }),
        Effect.forkScoped,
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
        return Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            yield* restore(permits.take(1));
            const id = next++;
            const done = Deferred.makeUnsafe<Ended>();
            waiting.set(id, done);
            port.postMessage(
              {
                _tag: "request",
                id,
                url: url.href,
                method: request.method,
                headers: sentHeaders(request),
              } satisfies HttpPortRequest,
              [],
            );
            const answer = yield* restore(Deferred.await(done)).pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() =>
                  port.postMessage(
                    { _tag: "cancel", id } satisfies HttpPortRequest,
                    [],
                  ),
                ),
              ),
            );
            return yield* response(request, answer);
          }),
        );
      });
    }),
  );

/** `layerPortHttpClient` over the `RequestPort` of the Worker. */
export const layerRequestPortHttpClient = (options: {
  readonly concurrency: number;
}): Layer.Layer<HttpClient.HttpClient> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const port = yield* RequestPort;
      if (port === undefined)
        return yield* cannotFail(
          "The plugin hosts start the Worker with a send function, so its initial message has a request port",
          new Error("The initial message of the Worker has no request port"),
        );
      return layerPortHttpClient(port, options);
    }),
  );

const decodeRequest = Schema.decodeUnknownOption(HttpPortRequestSchema);

const sent = (
  send: HttpPortSend,
  { url, method, headers }: Extract<HttpPortRequest, { _tag: "request" }>,
) =>
  Effect.tryPromise({
    try: () => send({ url, method, headers, throw: false }),
    catch: (cause) => (Error.isError(cause) ? cause.name : typeof cause),
  }).pipe(Effect.result);

/**
 * Serves the requests of `layerPortHttpClient` with `send`. The body of an
 * answer moves to the Worker, not a copy. A request that the Worker cancelled
 * runs to its end, and only its end crosses the port.
 */
export const layerHostHttpPort = (
  port: HttpMessagePort,
  send: HttpPortSend,
  category: readonly [string, ...string[]],
): Layer.Layer<never> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<
        Extract<HttpPortRequest, { _tag: "request" }> | undefined,
        Cause.Done
      >();
      const running = new Set<number>();
      const cancelled = new Set<number>();
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          port.onmessage = ({ data }: MessageEvent) => {
            const message = Option.getOrUndefined(decodeRequest(data));
            if (message?._tag === "cancel") {
              if (running.has(message.id)) cancelled.add(message.id);
              return;
            }
            if (message) running.add(message.id);
            Queue.offerUnsafe(requests, message);
          };
        }),
        () =>
          Effect.sync(() => {
            port.onmessage = null;
            port.close();
          }).pipe(Effect.ensuring(Queue.end(requests))),
      );
      const serve = (request: Extract<HttpPortRequest, { _tag: "request" }>) =>
        Effect.map(sent(send, request), (result) => {
          const { id } = request;
          running.delete(id);
          if (cancelled.delete(id))
            return port.postMessage(
              { _tag: "ended", id } satisfies HttpPortAnswer,
              [],
            );
          if (result._tag === "Failure")
            return port.postMessage(
              {
                _tag: "failed",
                id,
                name: result.failure,
              } satisfies HttpPortAnswer,
              [],
            );
          const { status, headers, arrayBuffer } = result.success;
          port.postMessage(
            {
              _tag: "answer",
              id,
              status,
              headers: Object.fromEntries(
                Object.entries(headers).map(([name, value]) => [
                  name,
                  typeof value === "string" ? value : value.join(", "),
                ]),
              ),
              body: arrayBuffer,
            } satisfies HttpPortAnswer,
            [arrayBuffer],
          );
        });
      yield* Stream.fromQueue(requests).pipe(
        Stream.mapEffect(
          (request) =>
            request
              ? serve(request)
              : Effect.logWarning(
                  "Ignored a malformed request of a Worker",
                ).pipe(withLogCategory(...category)),
          { concurrency: "unbounded" },
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
    }),
  );
