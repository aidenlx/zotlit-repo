import type { Exit } from "effect";
import { Effect, Scope, Stream } from "effect";

import type { Item } from "@zotlit/db";
import { valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { openScope } from "@zotlit/plugin-kernel/effect-scope.ts";

import type { SearchTarget } from "./guidance.ts";
import { openRerunSession } from "./rerun-session.ts";
import type { SearchState } from "./search-state.ts";
import type { ItemLookup, SearchHit, SearchOptions } from "./service.ts";

export interface SearchSession extends Disposable {
  search(query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  state(): SearchState;
  close(): void;
}

export interface SearchSessionOptions {
  readonly onStateChange?: () => void;
}

export interface ItemLookupHandle {
  search(query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  item(indexedKey: string): Promise<Item | null>;
  openSession(options?: SearchSessionOptions): SearchSession;
  state(): SearchState;
  open(target: SearchTarget): void;
}

const released = (exit: Exit.Exit<SearchHit[]>) => valueOr(exit, []);

export function bindItemLookup(
  bridge: Pick<EffectBridge, "runSync" | "runPromiseExit">,
  lookup: ItemLookup["Service"],
): ItemLookupHandle {
  return {
    state: () => bridge.runSync(lookup.state),
    open: (target) => {
      bridge.runSync(lookup.open(target));
    },
    search: (query, opts) =>
      bridge.runPromiseExit(lookup.search(query, opts)).then(released),
    item: (indexedKey) =>
      bridge
        .runPromiseExit(lookup.item(indexedKey))
        .then((exit) => valueOr(exit, null)),
    openSession: (options) => {
      const { scope, close } = openScope();
      const session = bridge.runSync(
        Scope.provide(openRerunSession(lookup), scope),
      );
      const end = () => void close();
      const changed = options?.onStateChange;
      if (changed)
        bridge.runSync(
          Effect.forkIn(
            Stream.runForEach(session.reruns, () => Effect.sync(changed)),
            scope,
          ),
        );
      return {
        search: (query, opts) =>
          bridge.runPromiseExit(session.search(query, opts)).then(released),
        state: () => bridge.runSync(lookup.state),
        close: end,
        [Symbol.dispose]: end,
      };
    },
  };
}
