import type { Handler } from "#obsidian/local-server/http-router.ts";
import type { HttpServerRequest } from "#obsidian/local-server/http-server-request.ts";
import type { HttpServerResponse } from "#obsidian/local-server/http-server-response.ts";
import type {
  DispatchedNotifyEvent,
  LiveUpdateAppDeps,
} from "#obsidian/local-server/live-update-app.ts";
import { Effect, Layer, Option, Redacted } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest as EffectHttpServerRequest,
} from "effect/http";
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api";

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
import {
  COMPANION_TOKEN_PREF,
  meetsMinimumVersion,
  OBSIDIAN_API_PREFIX,
  ObsidianApi,
  ObsidianAuth,
} from "@zotlit/protocol";

import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { pathname } from "#obsidian/local-server/http-server-request.ts";
import * as Response from "#obsidian/local-server/http-server-response.ts";

const HOST = /^(?:localhost\.?|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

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

const notifyGroup = (deps: LiveUpdateAppDeps) =>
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
        const event: DispatchedNotifyEvent = payload;
        deps.onNotify(event);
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

export const makeObsidianApi = Effect.fn("makeObsidianApi")(function* (
  deps: LiveUpdateAppDeps,
  fallback: Handler<never>,
  minimumVersion: string,
) {
  const zoteroPref = yield* ZoteroPref;

  const implemented = notifyGroup(deps).pipe(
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
      if (!isObsidianApiPath(request.url)) return yield* fallback(request);
      const host = request.headers.host;
      if (host === undefined || !HOST.test(host.trim()))
        return Response.empty({ status: 403 });
      if (!deps.enabled()) return Response.empty({ status: 404 });
      if (request.method !== "GET" && !deps.localItemIds()) {
        yield* Effect.logWarning(
          "Discarded request: it names items of Zotero on this computer, and the online library is the source",
        ).pipe(
          Effect.annotateLogs({ path: pathname(request) }),
          withLogCategory("live-update"),
        );
        if (request.method === "PUT") deps.refusedForSource();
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
