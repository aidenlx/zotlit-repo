import { it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { expect } from "vitest";

import { pendingStore } from "./storage.ts";

function allVaultsStorage() {
  const items = new Map<string, string>();
  return {
    get: (key: string) => items.get(key) ?? null,
    set: (key: string, value: string) => void items.set(key, value),
    remove: (key: string) => void items.delete(key),
    keys: () => [...items.keys()],
  };
}

function vaultStorage() {
  const items = new Map<string, unknown>();
  return {
    loadLocalStorage: (key: string) => items.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) =>
      void (value === null ? items.delete(key) : items.set(key, value)),
  };
}

const ROUTE = {
  state: "state-1",
  vaultId: "vault-a",
  expires: 1_000,
};

it.effect(
  "shares the route record between the vaults and keeps the verifier in the vault that started the sign-in",
  () =>
    Effect.gen(function* () {
      const allVaults = allVaultsStorage();
      const vaultA = pendingStore({ allVaults, vault: vaultStorage() });
      const vaultB = pendingStore({ allVaults, vault: vaultStorage() });

      yield* vaultA.begin(ROUTE, "verifier-1");

      const routeInB = yield* vaultB.route(ROUTE.state);
      const verifierInB = yield* vaultB.verifier(ROUTE.state);
      const verifierInA = yield* vaultA.verifier(ROUTE.state);
      expect(routeInB).toEqual(Option.some(ROUTE));
      expect(verifierInB).toEqual(Option.none());
      expect(verifierInA).toEqual(Option.some("verifier-1"));
    }),
);

it.effect(
  "removes the route and the verifier of a sign-in at its one end",
  () =>
    Effect.gen(function* () {
      const store = pendingStore({
        allVaults: allVaultsStorage(),
        vault: vaultStorage(),
      });
      yield* store.begin(ROUTE, "verifier-1");

      yield* store.end(ROUTE.state);

      const route = yield* store.route(ROUTE.state);
      const verifier = yield* store.verifier(ROUTE.state);
      expect(route).toEqual(Option.none());
      expect(verifier).toEqual(Option.none());
    }),
);

it.effect("reads a record that is not a route as no route", () =>
  Effect.gen(function* () {
    const allVaults = allVaultsStorage();
    allVaults.set("state-1", "not a route");
    const store = pendingStore({ allVaults, vault: vaultStorage() });

    const route = yield* store.route(ROUTE.state);
    const routes = yield* store.routes;
    expect(route).toEqual(Option.none());
    expect(routes).toEqual([]);
  }),
);

it.effect("lists the route records of every vault", () =>
  Effect.gen(function* () {
    const allVaults = allVaultsStorage();
    const store = pendingStore({ allVaults, vault: vaultStorage() });
    const other = { ...ROUTE, state: "state-2", vaultId: "vault-b" };
    yield* store.begin(ROUTE, "verifier-1");
    yield* store.begin(other, "verifier-2");

    const routes = yield* store.routes;

    expect(routes).toEqual([ROUTE, other]);
  }),
);
