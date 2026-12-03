import { Effect, Result, Schema } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import {
  batchUpdateRequestSchema,
  importNotesRequestSchema,
  notifyEventSchema,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
  SOURCE_MISMATCH_STATUS,
} from "@zotlit/protocol";
import type {
  DbUpdated,
  ImportMode,
  NotifyEvent,
  NoteStatusResponse,
  SourceMismatchResponse,
  UpdateScope,
} from "@zotlit/protocol";
import { decodeJson } from "@zotlit/shared/json";

import * as HttpRouter from "./http-router.ts";
import type { HttpServerRequest } from "./http-server-request.ts";
import { pathname, RequestError } from "./http-server-request.ts";
import * as Response from "./http-server-response.ts";
import { checkProtocol } from "./protocol-compat.ts";

const JSON_CONTENT_TYPE =
  /^application\/(?:[a-z.-]+\+)?json(?:;\s*[a-z0-9-]+=[^;]+)*$/i;

class BrowserRequestRefused extends Schema.TaggedError<
  BrowserRequestRefused,
  { readonly brand: unique symbol }
>()("BrowserRequestRefused", {}) {}
class RouteUnavailable extends Schema.TaggedError<
  RouteUnavailable,
  { readonly brand: unique symbol }
>()("RouteUnavailable", {}) {}
class ProtocolMismatch extends Schema.TaggedError<
  ProtocolMismatch,
  { readonly brand: unique symbol }
>()("ProtocolMismatch", {}) {}
class SourceRefused extends Schema.TaggedError<
  SourceRefused,
  { readonly brand: unique symbol }
>()("SourceRefused", {
  reason: Schema.Literals(["other-database", "online-library"]),
}) {}
class InvalidPayload extends Schema.TaggedError<
  InvalidPayload,
  { readonly brand: unique symbol }
>()("InvalidPayload", { issues: Schema.String }) {}

type Failure =
  | BrowserRequestRefused
  | HttpRouter.RouteNotFound
  | RouteUnavailable
  | ProtocolMismatch
  | SourceRefused
  | RequestError
  | InvalidPayload;

function errorResponse(
  error: Failure,
  method: string,
): Response.HttpServerResponse {
  switch (error._tag) {
    case "BrowserRequestRefused":
      return Response.empty({ status: 403 });
    case "RouteNotFound":
      return Response.text("404 Not Found", { status: 404 });
    case "RouteUnavailable":
      return Response.empty({ status: 404 });
    case "ProtocolMismatch":
      return Response.empty({ status: 426 });
    case "SourceRefused":
      return method === "PUT"
        ? Response.jsonUnsafe(
            { reason: error.reason } satisfies SourceMismatchResponse,
            { status: SOURCE_MISMATCH_STATUS },
          )
        : Response.empty();
    case "RequestError":
      return Response.text("Malformed JSON in request body", {
        status: 400,
        contentType: "text/plain;charset=UTF-8",
      });
    case "InvalidPayload":
      return Response.jsonUnsafe({ issues: error.issues }, { status: 400 });
  }
}

function jsonBody<S extends Schema.Decoder<unknown>>(
  schema: S,
  refusal: string,
) {
  const decode = Schema.decodeUnknownResult(schema);
  return Effect.fnUntraced(function* (request: HttpServerRequest) {
    let value: unknown = {};
    if (JSON_CONTENT_TYPE.test(request.headers["content-type"] ?? "")) {
      const text = yield* request.text;
      value = yield* decodeJson(text).pipe(
        Effect.mapError((cause) => RequestError.make({ cause })),
      );
    }
    const result = decode(value);
    if (Result.isSuccess(result)) return result.success;
    const issues = result.failure.message;
    yield* Effect.logWarning(refusal).pipe(
      Effect.annotateLogs({ issues }),
      withLogCategory("live-update"),
    );
    return yield* InvalidPayload.make({ issues });
  });
}

function senderDirs(event: NotifyEvent): Record<string, string> {
  const out: Record<string, string> = {};
  if (event.profilePath !== undefined) out.profilePath = event.profilePath;
  if (event.dataPath !== undefined) out.dataPath = event.dataPath;
  return out;
}

export type DispatchedNotifyEvent = Exclude<NotifyEvent, DbUpdated>;

export interface NoteStatusSource {
  whenIndexed(): Promise<boolean>;
  getIndexedItemKeys(): string[];
}

export interface LiveUpdateAppDeps {
  hostname(): string;
  enabled(): boolean;
  acceptedSourceIds(): readonly string[];
  localItemIds(): boolean;
  refusedForSource(): void;
  noteIndex: NoteStatusSource;
  onNotify(event: DispatchedNotifyEvent): void;
  onUpdateMany(event: {
    items: number[];
    scope: UpdateScope;
    profileId?: string;
  }): void;
  onImportNotes(event: { items: number[]; mode: ImportMode }): void;
}

function dnsName(name: string): string {
  return name.toLowerCase().replace(/\.$/, "");
}

function acceptsHost(host: string | undefined, hostname: string): boolean {
  if (host === undefined) return true;
  const name = host.replace(/:\d+$/, "");
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(name)) return true;
  if (/^\[[a-f\d:.]+\]$/i.test(name)) return URL.canParse(`http://${name}`);
  const dns = dnsName(name);
  return dns === "localhost" || dns === dnsName(hostname);
}

export function liveUpdateApp(
  deps: LiveUpdateAppDeps,
): HttpRouter.Handler<never> {
  const readNotify = jsonBody(
    notifyEventSchema,
    "Received notify event failed validation",
  );
  const readUpdate = jsonBody(
    batchUpdateRequestSchema,
    "Received literature-notes update failed validation",
  );
  const readImport = jsonBody(
    importNotesRequestSchema,
    "Received zotero-notes import failed validation",
  );

  const guard = Effect.fnUntraced(function* (request: HttpServerRequest) {
    if (!deps.enabled()) return yield* RouteUnavailable.make({});
    if (
      yield* checkProtocol(
        request.headers[PROTOCOL_VERSION_HEADER.toLowerCase()],
        "live-update",
        { transport: "http" },
      )
    ) {
      return yield* ProtocolMismatch.make({});
    }
    const expected = deps.acceptedSourceIds();
    const received = request.headers[SOURCE_ID_HEADER.toLowerCase()];
    if (received === undefined || !expected.includes(received)) {
      yield* Effect.logWarning("Discarded request: source id mismatch").pipe(
        Effect.annotateLogs({
          expected,
          received,
        }),
        withLogCategory("live-update"),
      );
      return yield* SourceRefused.make({
        reason: deps.localItemIds() ? "other-database" : "online-library",
      });
    }
    if (request.method !== "GET" && !deps.localItemIds()) {
      yield* Effect.logWarning(
        "Discarded request: it names items of Zotero on this computer, and the online library is the source",
      ).pipe(
        Effect.annotateLogs({ path: pathname(request) }),
        withLogCategory("live-update"),
      );
      if (request.method === "PUT") deps.refusedForSource();
      return yield* SourceRefused.make({ reason: "online-library" });
    }
  });

  const routes: HttpRouter.Route<Failure>[] = [
    HttpRouter.route(
      "POST",
      "/notify",
      Effect.fnUntraced(function* (request: HttpServerRequest) {
        const event = yield* readNotify(request);
        yield* Effect.logDebug("Received notify event").pipe(
          Effect.annotateLogs({
            event: event.event,
            ...senderDirs(event),
          }),
          withLogCategory("live-update"),
        );
        if (event.event !== "db/updated") deps.onNotify(event);
        return Response.empty();
      }),
    ),
    HttpRouter.route(
      "PUT",
      "/literature-notes",
      Effect.fnUntraced(function* (request: HttpServerRequest) {
        const body = yield* readUpdate(request);
        yield* Effect.logDebug("Received literature-notes update").pipe(
          Effect.annotateLogs({
            items: body.items.length,
            scope: body.scope,
          }),
          withLogCategory("live-update"),
        );
        void yieldToMain().then(() => {
          deps.onUpdateMany({
            items: body.items,
            scope: body.scope,
            ...(body.profileId === undefined
              ? {}
              : { profileId: body.profileId }),
          });
        });
        return Response.empty();
      }),
    ),
    HttpRouter.route(
      "PUT",
      "/zotero-notes",
      Effect.fnUntraced(function* (request: HttpServerRequest) {
        const body = yield* readImport(request);
        yield* Effect.logDebug("Received zotero-notes import").pipe(
          Effect.annotateLogs({
            items: body.items.length,
            mode: body.mode,
          }),
          withLogCategory("live-update"),
        );
        void yieldToMain().then(() => {
          deps.onImportNotes({ items: body.items, mode: body.mode });
        });
        return Response.empty();
      }),
    ),
    HttpRouter.route(
      "GET",
      "/literature-notes",
      Effect.fnUntraced(function* () {
        if (!(yield* Effect.promise(() => deps.noteIndex.whenIndexed())))
          return yield* RouteUnavailable.make({});
        const keys = deps.noteIndex.getIndexedItemKeys();
        yield* Effect.logDebug("Answered literature-notes status query").pipe(
          Effect.annotateLogs({
            keys: keys.length,
          }),
          withLogCategory("live-update"),
        );
        return Response.jsonUnsafe({ keys } satisfies NoteStatusResponse);
      }),
    ),
  ];
  const dispatch = HttpRouter.toHttpEffect(routes, { guard });
  const handle: HttpRouter.Handler<Failure> = (request) =>
    Object.hasOwn(request.headers, "origin") ||
    Object.hasOwn(request.headers, "sec-fetch-site") ||
    !acceptsHost(request.headers.host, deps.hostname())
      ? Effect.fail(BrowserRequestRefused.make({}))
      : dispatch(request);
  return (request) =>
    handle(request).pipe(
      Effect.catch((error) =>
        Effect.succeed(errorResponse(error, request.method)),
      ),
    );
}
