import type { Exit } from "effect";
import { Effect, Scope, Stream } from "effect";

import { valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { openScope } from "@zotlit/plugin-kernel/effect-scope.ts";

import type {
  ItemLookup,
  SearchHit,
  SearchNotice,
  SearchOptions,
} from "./service.ts";

export interface SearchSession extends Disposable {
  search(query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  missingComponent(): SearchNotice | null;
  close(): void;
}

export interface SearchSessionOptions {
  readonly onIndexChange?: () => void;
}

export interface ItemLookupHandle {
  search(query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  openSession(options?: SearchSessionOptions): SearchSession;
}

const released = (exit: Exit.Exit<SearchHit[]>) => valueOr(exit, []);

export function bindItemLookup(
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">,
  lookup: ItemLookup["Service"],
): ItemLookupHandle {
  return {
    search: (query, opts) =>
      bridge.runPromiseExit(lookup.search(query, opts)).then(released),
    openSession: (options) => {
      const { scope, close } = openScope();
      const session = bridge.runSync(Scope.provide(lookup.openSession, scope));
      const end = () => void close();
      let missing: SearchNotice | null = null;
      let empty = false;
      const listener = options?.onIndexChange;
      if (listener)
        bridge.runSync(
          Effect.forkIn(
            Stream.runForEach(Stream.drop(lookup.indexChanges, 1), () =>
              Effect.sync(() => {
                if (empty) listener();
              }),
            ),
            scope,
          ),
        );
      return {
        search: (query, opts) =>
          bridge
            .runPromiseExit(
              Effect.tap(session.search(query, opts), (hits) =>
                Effect.flatMap(
                  hits.length === 0
                    ? session.missingComponent
                    : Effect.succeed(null),
                  (need) =>
                    Effect.sync(() => {
                      empty = hits.length === 0;
                      missing = need;
                    }),
                ),
              ),
            )
            .then(released),
        missingComponent: () => missing,
        close: end,
        [Symbol.dispose]: end,
      };
    },
  };
}
