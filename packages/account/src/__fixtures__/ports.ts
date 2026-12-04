import { Effect, Layer, Option, Redacted } from "effect";

import type { Transaction } from "#core/oauth.ts";
import type { PendingRoute } from "#core/ports.ts";
import {
  Browser,
  BrowserOpenFailed,
  PendingStore,
  RevocationStore,
  TokenStore,
  TokenStoreFailed,
} from "#core/ports.ts";

export function memoryPendingStore() {
  const routes = new Map<string, PendingRoute>();
  const transactions = new Map<string, Transaction>();
  return {
    routes,
    transactions,
    layer: Layer.succeed(
      PendingStore,
      PendingStore.of({
        routes: Effect.sync(() => [...routes.values()]),
        route: (state) =>
          Effect.sync(() => Option.fromNullishOr(routes.get(state))),
        transaction: (state) =>
          Effect.sync(() => Option.fromNullishOr(transactions.get(state))),
        begin: (route, transaction) =>
          Effect.sync(() => {
            routes.set(route.state, route);
            transactions.set(route.state, transaction);
          }),
        end: (state) =>
          Effect.sync(() => {
            routes.delete(state);
            transactions.delete(state);
          }),
      }),
    ),
  };
}

export function recordingBrowser() {
  const opened: string[] = [];
  const ended: string[] = [];
  const calls: ("open" | "close")[] = [];
  const page: {
    refusesOpen: boolean;
    refusesEndSession: boolean;
    opening: Effect.Effect<void, BrowserOpenFailed>;
  } = { refusesOpen: false, refusesEndSession: false, opening: Effect.void };
  return {
    opened,
    ended,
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
        endSession: (url) =>
          Effect.suspend(() => {
            if (page.refusesEndSession)
              return Effect.fail(BrowserOpenFailed.make({}));
            ended.push(url);
            return Effect.void;
          }),
      }),
    ),
  };
}

export function memoryTokenStore(record?: string) {
  const { held, service } = memoryTextStore(record);
  return { held, layer: Layer.succeed(TokenStore, service) };
}

export function memoryRevocationStore(record?: string) {
  const { held, service } = memoryTextStore(record);
  return {
    held,
    layer: Layer.succeed(RevocationStore, RevocationStore.of(service)),
  };
}

function memoryTextStore(record?: string) {
  const held: {
    record: Option.Option<string>;
    refusesWrites: boolean;
    refusesClears: boolean;
    writing: Effect.Effect<void>;
    cleared: Effect.Effect<void>;
  } = {
    record: Option.fromUndefinedOr(record),
    refusesWrites: false,
    refusesClears: false,
    writing: Effect.void,
    cleared: Effect.void,
  };
  return {
    held,
    service: TokenStore.of({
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
          return held.cleared;
        }),
      }),
  };
}
