import { Cause, Effect, ErrorReporter, SchemaIssue, SemVer } from "effect";
import { SecureRandom } from "effect/crypto";
import {
  Headers,
  HttpBody,
  HttpEffect,
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import type { HttpApiError } from "effect/http-api";
import { HttpApiMiddleware } from "effect/http-api";
import type * as Types from "effect/Types";

import { API_PREFIX, REQUEST_ID_HEADER } from "./conventions.ts";
import { ClientUpdateRequired, ServiceUnavailable } from "./errors.ts";
import { CLIENT_VERSION_HEADER } from "./middleware.ts";
import {
  InternalError,
  InvalidRequest,
  RequestProblems,
  RouteMissing,
} from "./problems.ts";
import { meetsMinimumVersion } from "./version.ts";
import { withStep } from "./worker-log.ts";

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const issuesOf = (error: HttpApiError.HttpApiSchemaError) =>
  formatIssues(error.cause.issue).issues.map((issue) => ({
    path: [
      error.kind.toLowerCase(),
      ...(issue.path ?? []).map((segment) => {
        const key = typeof segment === "object" ? segment.key : segment;
        return typeof key === "number" ? key : String(key);
      }),
    ],
    message: issue.message,
  }));

export const layerRequestProblems = HttpApiMiddleware.layerSchemaErrorTransform(
  RequestProblems,
  (error) =>
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.andThen(
          ErrorReporter.report(Cause.fail(error)),
          HttpServerRespondable.toResponse(InternalError.make({})),
        )
      : Effect.fail(InvalidRequest.make({ errors: issuesOf(error) })),
);

const fallbackProblems = new Map<
  number,
  () => HttpServerRespondable.Respondable
>([
  [400, () => InvalidRequest.make({})],
  [404, () => RouteMissing.make({})],
  [500, () => InternalError.make({})],
  [503, () => ServiceUnavailable.make({})],
]);

const PROBLEM_CONTENT_TYPE = "application/problem+json";

const isProblem = (response: HttpServerResponse.HttpServerResponse) =>
  "contentType" in response.body &&
  response.body.contentType?.startsWith(PROBLEM_CONTENT_TYPE) === true;

const asProblem = (response: HttpServerResponse.HttpServerResponse) => {
  const fallback = fallbackProblems.get(response.status);
  if (fallback === undefined || isProblem(response))
    return Effect.succeed(response);
  return Effect.map(HttpServerRespondable.toResponse(fallback()), (problem) =>
    HttpServerResponse.setHeaders(
      problem,
      Headers.remove(response.headers, "content-type"),
    ),
  );
};

const RETRY_AFTER_STATUSES = new Set([429, 503]);

const requestIds = new WeakMap<HttpServerRequest.HttpServerRequest, string>();

export const requestIdOf = (request: HttpServerRequest.HttpServerRequest) =>
  requestIds.get(request);

const withRequestId = (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
) =>
  response.body._tag === "Uint8Array" && isProblem(response)
    ? HttpServerResponse.setBody(
        response,
        HttpBody.jsonUnsafe(
          {
            ...JSON.parse(new TextDecoder().decode(response.body.body)),
            request_id: requestId,
          },
          response.body.contentType,
        ),
      )
    : response;

const finish = (
  response: HttpServerResponse.HttpServerResponse,
  requestId: string,
  retryAfterSeconds: number,
) => {
  const identified = HttpServerResponse.setHeaders(
    withRequestId(response, requestId),
    { [REQUEST_ID_HEADER]: requestId, "cache-control": "no-store" },
  );
  return RETRY_AFTER_STATUSES.has(response.status) &&
    response.headers["retry-after"] === undefined
    ? HttpServerResponse.setHeader(
        identified,
        "retry-after",
        String(retryAfterSeconds),
      )
    : identified;
};

const isRouteNotFound = (error: unknown) =>
  HttpServerError.isHttpServerError(error) &&
  error.reason._tag === "RouteNotFound";

const isApiPath = (url: string) => {
  const path = url.split("?", 1)[0];
  return path === API_PREFIX || path?.startsWith(`${API_PREFIX}/`) === true;
};

export const httpConventions = <E, R>(options: {
  readonly minimumClientVersion: Effect.Effect<string, E, R>;
  readonly retryAfterSeconds: number;
}) =>
  HttpRouter.middleware(
    Effect.map(options.minimumClientVersion, (minimumVersion) => {
      const floor = SemVer.parseUnsafe(minimumVersion);
      const refusal = HttpServerRespondable.toResponse(
        ClientUpdateRequired.make({ minimum_version: minimumVersion }),
      );
      return (
        app: Effect.Effect<
          HttpServerResponse.HttpServerResponse,
          Types.unhandled
        >,
      ) =>
        Effect.gen(function* () {
          const requestId = `req_${SecureRandom.uuidV4Unsafe().replaceAll("-", "")}`;
          const request = yield* HttpServerRequest.HttpServerRequest;
          requestIds.set(request, requestId);
          yield* HttpEffect.appendPreResponseHandler((_request, response) =>
            Effect.map(asProblem(response), (problem) =>
              finish(problem, requestId, options.retryAfterSeconds),
            ),
          );
          const outdated =
            isApiPath(request.url) &&
            !meetsMinimumVersion(request.headers[CLIENT_VERSION_HEADER], floor);
          return yield* withStep({ requestId })(
            outdated
              ? Effect.catchIf(app, isRouteNotFound, () => refusal)
              : app,
          );
        });
    }),
    { global: true },
  );
