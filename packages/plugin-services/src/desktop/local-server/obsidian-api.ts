import type {
  ImportNotesRequest,
  UpdateManyRequest,
} from "#core/local-server/service.ts";
import type { HttpServerRequest } from "#obsidian/local-server/http-server-request.ts";
import type { HttpServerResponse } from "#obsidian/local-server/http-server-response.ts";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest as EffectHttpServerRequest,
} from "effect/http";
import {
  HttpApiBuilder,
  HttpApiError,
  HttpApiMiddleware,
} from "effect/http-api";

import {
  CLIENT_VERSION_HEADER,
  ClientUpdateRequired,
  ClientVersion,
  InvalidRequest,
  RequestProblems,
  Unauthorized,
} from "@zotlit/cloud-contract";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import {
  COMPANION_TOKEN_PREF,
  meetsMinimumVersion,
  OBSIDIAN_API_PREFIX,
  ObsidianApi,
  ObsidianAuth,
  OnlineLibrarySource,
} from "@zotlit/protocol";
import type { ObsidianNotifyEvent } from "@zotlit/protocol";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { pathname } from "#obsidian/local-server/http-server-request.ts";
import * as Response from "#obsidian/local-server/http-server-response.ts";

const HOST = /^(?:localhost\.?|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

export type DispatchedNotifyEvent = Exclude<
  ObsidianNotifyEvent,
  { readonly event: "db/updated" } | { readonly event: "unknown" }
>;

export interface NoteStatusSource {
  whenIndexed(): Promise<boolean>;
  getIndexedItemKeys(): string[];
}

export interface ObsidianApiDeps {
  enabled(): boolean;
  localItemIds(): boolean;
  refusedForSource(): void;
  noteIndex: NoteStatusSource;
  onNotify(event: DispatchedNotifyEvent): void;
  onUpdateMany(event: UpdateManyRequest): void;
  onImportNotes(event: ImportNotesRequest): void;
}

const isObsidianApiPath = (url: string) => {
  const path = pathname({ url });
  return (
    path === OBSIDIAN_API_PREFIX || path.startsWith(`${OBSIDIAN_API_PREFIX}/`)
  );
};

const authLayer = (zoteroPref: ZoteroPref["Service"]) =>
  Layer.succeed(ObsidianAuth)(
    ObsidianAuth.of({
      bearer: Effect.fnUntraced(function* (next, { credential }) {
        const stored = yield* zoteroPref.get(COMPANION_TOKEN_PREF);
        if (
          typeof stored !== "string" ||
          stored.length === 0 ||
          Redacted.value(credential) !== stored
        )
          return yield* Unauthorized.make({});
        return yield* next;
      }),
    }),
  );

const versionLayer = (minimumVersion: string) =>
  Layer.succeed(ClientVersion)(
    ClientVersion.of(
      Effect.fnUntraced(function* (httpEffect) {
        const request = yield* EffectHttpServerRequest.HttpServerRequest;
        if (
          !meetsMinimumVersion(
            request.headers[CLIENT_VERSION_HEADER],
            minimumVersion,
          )
        )
          return yield* ClientUpdateRequired.make({
            minimum_version: minimumVersion,
          });
        return yield* httpEffect;
      }),
    ),
  );

const problemsLayer = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestProblems,
  () => Effect.fail(InvalidRequest.make({})),
);

const notifyGroup = (deps: ObsidianApiDeps) =>
  HttpApiBuilder.group(ObsidianApi, "notify", (handlers) =>
    handlers.handle("send", ({ payload }) =>
      Effect.gen(function* () {
        yield* Effect.logDebug("Received notify event").pipe(
          Effect.annotateLogs({
            event: payload.event,
            ...senderDirs(payload),
          }),
          withLogCategory("live-update"),
        );
        if (payload.event === "db/updated" || payload.event === "unknown")
          return;
        deps.onNotify(payload);
      }),
    ),
  );

const literatureNotesGroup = (deps: ObsidianApiDeps) =>
  HttpApiBuilder.group(ObsidianApi, "literatureNotes", (handlers) =>
    handlers
      .handle("update", ({ payload }) =>
        Effect.gen(function* () {
          yield* Effect.logDebug("Received literature-notes update").pipe(
            Effect.annotateLogs({
              items: payload.items.length,
              scope: payload.scope,
            }),
            withLogCategory("live-update"),
          );
          void yieldToMain().then(() => {
            deps.onUpdateMany({
              items: payload.items,
              scope: payload.scope,
              ...(payload.profileId === undefined
                ? {}
                : { profileId: payload.profileId }),
            });
          });
        }),
      )
      .handle("status", () =>
        Effect.gen(function* () {
          if (!(yield* Effect.promise(() => deps.noteIndex.whenIndexed())))
            return yield* HttpApiError.NotFound.make({});
          const keys = deps.noteIndex.getIndexedItemKeys();
          yield* Effect.logDebug("Answered literature-notes status query").pipe(
            Effect.annotateLogs({ keys: keys.length }),
            withLogCategory("live-update"),
          );
          return { keys };
        }),
      ),
  );

const zoteroNotesGroup = (deps: ObsidianApiDeps) =>
  HttpApiBuilder.group(ObsidianApi, "zoteroNotes", (handlers) =>
    handlers.handle("import", ({ payload }) =>
      Effect.gen(function* () {
        yield* Effect.logDebug("Received zotero-notes import").pipe(
          Effect.annotateLogs({
            items: payload.items.length,
            mode: payload.mode,
          }),
          withLogCategory("live-update"),
        );
        void yieldToMain().then(() => {
          deps.onImportNotes({ items: payload.items, mode: payload.mode });
        });
      }),
    ),
  );

function senderDirs(event: {
  readonly profilePath?: string | undefined;
  readonly dataPath?: string | undefined;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (event.profilePath !== undefined) out.profilePath = event.profilePath;
  if (event.dataPath !== undefined) out.dataPath = event.dataPath;
  return out;
}

async function toResponse(
  response: globalThis.Response,
): Promise<HttpServerResponse> {
  const text = await response.text();
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  return {
    status: response.status,
    headers,
    body: text.length === 0 ? undefined : text,
  };
}

const encodeOnlineLibrary = Schema.encodeEffect(
  Schema.fromJsonString(OnlineLibrarySource),
);

const onlineLibraryResponse = Effect.gen(function* () {
  const body = yield* encodeOnlineLibrary(OnlineLibrarySource.make({})).pipe(
    cannotFail("The online-library problem always encodes"),
  );
  return Response.text(body, {
    status: 409,
    contentType: "application/problem+json",
  });
});

export const makeObsidianApi = Effect.fn("makeObsidianApi")(function* (
  deps: ObsidianApiDeps,
  minimumVersion: string,
) {
  const zoteroPref = yield* ZoteroPref;

  const implemented = Layer.mergeAll(
    notifyGroup(deps),
    literatureNotesGroup(deps),
    zoteroNotesGroup(deps),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        authLayer(zoteroPref),
        versionLayer(minimumVersion),
        problemsLayer,
      ),
    ),
  );
  const appLayer = HttpApiBuilder.layer(ObsidianApi).pipe(
    Layer.provide(implemented),
    Layer.provide(HttpServer.layerServices),
    Layer.provideMerge(Layer.succeedContext(logServices)),
  );
  const web = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(appLayer, {
        disableLogger: true,
        middleware: (effect) => effect,
      }),
    ),
    (web) => Effect.promise(() => web.dispose()),
  );
  yield* Effect.promise(() => web.ready());

  return (request: HttpServerRequest) =>
    Effect.gen(function* () {
      if (
        Object.hasOwn(request.headers, "origin") ||
        Object.hasOwn(request.headers, "sec-fetch-site")
      )
        return Response.empty({ status: 403 });
      const host = request.headers.host;
      if (host === undefined || !HOST.test(host.trim()))
        return Response.empty({ status: 403 });
      if (!isObsidianApiPath(request.url))
        return Response.text("404 Not Found", { status: 404 });
      if (!deps.enabled()) return Response.empty({ status: 404 });
      if (request.method !== "GET" && !deps.localItemIds()) {
        yield* Effect.logWarning(
          "Discarded request: it names items of Zotero on this computer, and the online library is the source",
        ).pipe(
          Effect.annotateLogs({ path: pathname(request) }),
          withLogCategory("live-update"),
        );
        if (request.method === "PUT") {
          deps.refusedForSource();
          return yield* onlineLibraryResponse;
        }
        return Response.empty();
      }
      let body: string | undefined;
      if (request.method !== "GET" && request.method !== "HEAD") {
        const text = yield* Effect.option(request.text);
        if (Option.isNone(text))
          return Response.text("Malformed JSON in request body", {
            status: 400,
            contentType: "text/plain;charset=UTF-8",
          });
        body = text.value;
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers))
        if (value !== undefined) headers.set(name, value);
      const webRequest = new Request(`http://${host}${request.url}`, {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      const response = yield* Effect.promise(() => web.handler(webRequest));
      return yield* Effect.promise(() => toResponse(response));
    });
});
