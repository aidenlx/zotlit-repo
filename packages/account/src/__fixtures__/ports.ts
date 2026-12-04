import { Effect, Layer, Option, Redacted } from "effect";

import type { PendingRoute } from "#core/ports.ts";
import {
  Browser,
  BrowserOpenFailed,
  PendingStore,
  TokenStore,
  TokenStoreFailed,
} from "#core/ports.ts";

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
  const calls: ("open" | "close")[] = [];
  const page: {
    refusesOpen: boolean;
    opening: Effect.Effect<void, BrowserOpenFailed>;
  } = { refusesOpen: false, opening: Effect.void };
  return {
    opened,
    calls,
    page,
    layer: Layer.succeed(
      Browser,
      Browser.of({
        open: (url) =>
          Effect.suspend(() => {
            if (page.refusesOpen)
              return Effect.fail(BrowserOpenFailed.make({}));
            opened.push(url);
            return Effect.andThen(
              page.opening,
              Effect.sync(() => {
                calls.push("open");
              }),
            );
          }),
        close: Effect.sync(() => {
          calls.push("close");
        }),
      }),
    ),
  };
}

export function memoryTokenStore(record?: string) {
  const held: {
    record: Option.Option<string>;
    refusesWrites: boolean;
    refusesClears: boolean;
    writing: Effect.Effect<void>;
  } = {
    record: Option.fromUndefinedOr(record),
    refusesWrites: false,
    refusesClears: false,
    writing: Effect.void,
  };
  return {
    held,
    layer: Layer.succeed(
      TokenStore,
      TokenStore.of({
        read: Effect.sync(() =>
          Option.map(held.record, (text) => Redacted.make(text)),
        ),
        write: (text) =>
          Effect.suspend(() => {
            if (held.refusesWrites)
              return Effect.fail(TokenStoreFailed.make({}));
            return Effect.andThen(
              held.writing,
              Effect.sync(() => {
                held.record = Option.some(Redacted.value(text));
              }),
            );
          }),
        clear: Effect.suspend(() => {
          if (held.refusesClears)
            return Effect.fail(TokenStoreFailed.make({}));
          held.record = Option.none();
          return Effect.void;
        }),
      }),
    ),
  };
}
