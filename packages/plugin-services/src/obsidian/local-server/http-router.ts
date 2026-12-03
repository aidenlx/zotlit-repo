import { Effect, Schema } from "effect";

import type { HttpServerRequest } from "./http-server-request.ts";
import { pathname } from "./http-server-request.ts";
import type { HttpServerResponse } from "./http-server-response.ts";

export class RouteNotFound extends Schema.TaggedError<
  RouteNotFound,
  { readonly brand: unique symbol }
>()("RouteNotFound", {}) {}

export type PathInput = `/${string}`;

export type Handler<E> = (
  request: HttpServerRequest,
) => Effect.Effect<HttpServerResponse, E>;

export interface Route<E> {
  readonly method: string;
  readonly path: PathInput;
  readonly handler: Handler<E>;
}

export const route = <E>(
  method: "GET" | "POST" | "PUT",
  path: PathInput,
  handler: Handler<E>,
): Route<E> => ({ method, path, handler });

export function toHttpEffect<E, G>(
  routes: ReadonlyArray<Route<E>>,
  options: {
    readonly guard: (request: HttpServerRequest) => Effect.Effect<void, G>;
  },
): Handler<E | G | RouteNotFound> {
  const paths = new Set<string>(routes.map((route) => route.path));
  return (request) =>
    Effect.gen(function* () {
      const path = pathname(request);
      const routePath = path.endsWith("/") ? path.slice(0, -1) : path;
      if (!paths.has(routePath)) return yield* RouteNotFound.make({});
      yield* options.guard(request);
      const method = request.method === "HEAD" ? "GET" : request.method;
      const found = routes.find(
        (route) => route.path === routePath && route.method === method,
      );
      if (found === undefined) return yield* RouteNotFound.make({});
      return yield* found.handler(request);
    });
}
