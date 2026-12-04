import { Effect, Layer, Option } from "effect";

import type { PendingRoute } from "#core/ports.ts";
import { Browser, PendingStore } from "#core/ports.ts";

export function memoryPendingStore() {
  const routes = new Map<string, PendingRoute>();
  const verifiers = new Map<string, string>();
  return {
    routes,
    verifiers,
    layer: Layer.succeed(
      PendingStore,
      PendingStore.of({
        routes: Effect.sync(() => [...routes.values()]),
        route: (state) =>
          Effect.sync(() => Option.fromNullishOr(routes.get(state))),
        verifier: (state) =>
          Effect.sync(() => Option.fromNullishOr(verifiers.get(state))),
        begin: (route, verifier) =>
          Effect.sync(() => {
            routes.set(route.state, route);
            verifiers.set(route.state, verifier);
          }),
        end: (state) =>
          Effect.sync(() => {
            routes.delete(state);
            verifiers.delete(state);
          }),
      }),
    ),
  };
}

export function recordingBrowser() {
  const opened: string[] = [];
  return {
    opened,
    layer: Layer.succeed(
      Browser,
      Browser.of({
        open: (url) =>
          Effect.sync(() => {
            opened.push(url);
          }),
      }),
    ),
  };
}
