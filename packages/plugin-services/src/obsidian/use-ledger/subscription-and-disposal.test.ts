import { it } from "@effect/vitest";
import { Stream } from "effect";
import { Effect } from "effect";
import { expect } from "vitest";

import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";

import { buildUseLedger, ledgerHost } from "./__fixtures__/use-ledger.ts";
import type { Ledger } from "./service.ts";

it.effect("keeps a throwing listener subscribed for later Uses", () =>
  Effect.gen(function* () {
    const stack = yield* Effect.acquireDisposable(
      Effect.promise(async () => new AsyncDisposableStack()),
    );
    const ledger = buildUseLedger(ledgerHost(), stack);
    const received: Ledger[] = [];
    const { promise, resolve } = Promise.withResolvers<void>();
    stack.defer(
      subscribe(ledger.runtime, Stream.drop(ledger.changes, 1), (next) => {
        received.push(next);
        if (received.length === 1) throw new Error("listener failed");
        if ("AAAAAAAC" in next) resolve();
      }),
    );

    yield* ledger.record("AAAAAAAB", "opened");
    yield* ledger.record("AAAAAAAC", "opened");
    yield* Effect.promise(() => promise);

    expect(received.map((next) => Object.keys(next).sort())).toEqual([
      ["AAAAAAAB"],
      ["AAAAAAAB", "AAAAAAAC"],
    ]);
    const last = yield* ledger.current;
    yield* Effect.promise(() => stack.disposeAsync());
    const current = yield* ledger.current;
    expect(current).toBe(last);
    const getResult = yield* ledger.get("AAAAAAAB");
    expect(getResult).toBe(last.AAAAAAAB);
    const uses = yield* ledger.uses;
    expect(Object.keys(uses).sort()).toEqual(["AAAAAAAB", "AAAAAAAC"]);
    yield* ledger.record("AAAAAAAD", "opened");
    const afterRecord = yield* ledger.current;
    expect(afterRecord).toBe(last);
    expect(() =>
      subscribe(ledger.runtime, Stream.drop(ledger.changes, 1), () => {
        throw new Error("closed listener");
      })(),
    ).not.toThrow();
  }),
);
