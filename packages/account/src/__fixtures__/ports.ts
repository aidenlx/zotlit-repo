import { Effect, Layer, Option, Queue, Redacted, Stream } from "effect";

import type { Transaction } from "#core/oauth.ts";
import type { PageEnd, PendingRoute } from "#core/ports.ts";
import {
  Browser,
  BrowserOpenFailed,
  PendingStore,
  RevocationStore,
  TokenStore,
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
        withdraw: (state) =>
          Effect.sync(() => {
            const route = routes.get(state);
            if (route) routes.set(state, { ...route, withdrawn: true });
            transactions.delete(state);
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
  const closes: PageEnd[] = [];
  const page: {
    refusesOpen: boolean;
  } = { refusesOpen: false };
  const watchers = new Set<() => void>();
  const pulls = { started: 0, checks: new Set<() => void>() };
  const back = Effect.suspend(() => {
    const handled = pulls.started + watchers.size;
    for (const watcher of watchers) watcher();
    return Effect.callback<void>((resume) => {
      const check = () => {
        if (pulls.started < handled) return;
        pulls.checks.delete(check);
        resume(Effect.void);
      };
      pulls.checks.add(check);
      check();
      return Effect.sync(() => pulls.checks.delete(check));
    });
  });
  return {
    opened,
    ended,
    calls,
    closes,
    page,
    back,
    layer: Layer.succeed(
      Browser,
      Browser.of({
        open: (url) =>
          Effect.suspend(() => {
            if (page.refusesOpen)
              return Effect.fail(BrowserOpenFailed.make({}));
            opened.push(url);
            calls.push("open");
            return Effect.void;
          }),
        close: (end) =>
          Effect.sync(() => {
            calls.push("close");
            closes.push(end);
          }),
        endSession: (url) =>
          Effect.sync(() => {
            ended.push(url);
          }),
        closedWithoutReturn: Stream.empty,
        closedByUser: Stream.unwrap(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<void>();
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                const watcher = () => {
                  Queue.offerUnsafe(queue, undefined);
                };
                watchers.add(watcher);
                return watcher;
              }),
              (watcher) =>
                Effect.sync(() => {
                  watchers.delete(watcher);
                }),
            );
            return Stream.fromEffectRepeat(
              Effect.andThen(
                Effect.sync(() => {
                  pulls.started += 1;
                  for (const check of pulls.checks) check();
                }),
                Queue.take(queue),
              ),
            );
          }),
        ),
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
    writing: Effect.Effect<void>;
    changed: Effect.Effect<void>;
  } = {
    record: Option.fromUndefinedOr(record),
    writing: Effect.void,
    changed: Effect.void,
  };
  return {
    held,
    service: TokenStore.of({
        read: Effect.sync(() =>
          Option.map(held.record, (text) => Redacted.make(text)),
        ),
        write: (text) =>
          Effect.suspend(() => held.writing).pipe(
            Effect.andThen(
              Effect.sync(() => {
                held.record = Option.some(Redacted.value(text));
              }),
            ),
            Effect.andThen(Effect.suspend(() => held.changed)),
          ),
        clear: Effect.suspend(() => {
          held.record = Option.none();
          return held.changed;
        }),
      }),
  };
}
