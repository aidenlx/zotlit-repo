import { it } from "@effect/vitest";
import { Effect, Option, Redacted } from "effect";
import { expect } from "vitest";

import {
  pendingStore,
  SESSION_SECRET_KEY,
  sessionSecretId,
  tokenStore,
  vaultSecretIds,
} from "./storage.ts";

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

const SESSION_ID = "zotlit-cloud-session-7db47cc7c11d891553325ede0154513b";

const ROUTE = {
  state: "state-1",
  vaultId: "vault-a",
  expires: 1_000,
};

const transactionOf = (state: string) => ({
  issuer: "https://account.test/api/auth",
  clientId: "zotlit-obsidian",
  state,
  codeVerifier: `verifier-of-${state}`,
  redirectUri: "obsidian://zotlit-auth/callback",
  requestedAt: 400,
});
const TRANSACTION = transactionOf(ROUTE.state);

it.effect(
  "shares the route record between the vaults and keeps the transaction in the vault that started the sign-in",
  () =>
    Effect.gen(function* () {
      const allVaults = allVaultsStorage();
      const vaultA = pendingStore({ allVaults, vault: vaultStorage() });
      const vaultB = pendingStore({ allVaults, vault: vaultStorage() });

      yield* vaultA.begin(ROUTE, TRANSACTION);

      const routeInB = yield* vaultB.route(ROUTE.state);
      const transactionInB = yield* vaultB.transaction(ROUTE.state);
      const transactionInA = yield* vaultA.transaction(ROUTE.state);
      expect(routeInB).toEqual(Option.some(ROUTE));
      expect(transactionInB).toEqual(Option.none());
      expect(transactionInA).toEqual(Option.some(TRANSACTION));
    }),
);

it.effect(
  "removes the route and the transaction of a sign-in at its one end",
  () =>
    Effect.gen(function* () {
      const store = pendingStore({
        allVaults: allVaultsStorage(),
        vault: vaultStorage(),
      });
      yield* store.begin(ROUTE, TRANSACTION);

      yield* store.end(ROUTE.state);

      const route = yield* store.route(ROUTE.state);
      const transaction = yield* store.transaction(ROUTE.state);
      expect(route).toEqual(Option.none());
      expect(transaction).toEqual(Option.none());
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
    yield* store.begin(ROUTE, TRANSACTION);
    yield* store.begin(other, transactionOf(other.state));

    const routes = yield* store.routes;

    expect(routes).toEqual([ROUTE, other]);
  }),
);

function secretStorage(held: Record<string, string> = {}) {
  const writes: [id: string, secret: string][] = [];
  return {
    held,
    writes,
    getSecret: (id: string) => held[id] ?? null,
    setSecret: (id: string, secret: string) => {
      if (!/^[a-z0-9-]+$/.test(id) || id.length > 64)
        throw new Error("The secret ID is invalid");
      held[id] = secret;
      writes.push([id, secret]);
    },
  };
}

it.effect(
  "names the session record after its vault with an ID that Obsidian accepts, on a host that holds the secrets of every vault in one store",
  () =>
    Effect.gen(function* () {
      const ids = yield* Effect.forEach(
        [
          "vault-a",
          "0123456789abcdef",
          "/storage/emulated/0/Documents/Test",
          "documents/Fixture",
          "documents/archive/Fixture",
        ],
        (vaultId) => sessionSecretId(vaultId),
        { concurrency: 1 },
      );

      expect(ids[0]).toBe(SESSION_ID);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z0-9-]{1,64}$/);
    }),
);

it.effect(
  "keeps the session record as one secret under the ID of its vault, and reads it again",
  () =>
    Effect.gen(function* () {
      const secrets = secretStorage({ "another-secret": "kept" });
      const store = tokenStore(secrets, SESSION_ID);

      const empty = yield* store.read;
      yield* store.write(Redacted.make("a record"));
      const read = yield* tokenStore(secrets, SESSION_ID).read;
      expect(empty).toEqual(Option.none());
      expect(Option.map(read, (record) => Redacted.value(record))).toEqual(
        Option.some("a record"),
      );
      expect(secrets.held).toEqual({
        "another-secret": "kept",
        [SESSION_ID]: "a record",
      });
    }),
);

it.effect(
  "clears the record with an empty secret, which reads as no record, and writes nothing when no record is held",
  () =>
    Effect.gen(function* () {
      const secrets = secretStorage();
      const store = tokenStore(secrets, SESSION_ID);

      yield* store.clear;
      const untouched = [...secrets.writes];
      yield* store.write(Redacted.make("a record"));
      yield* store.clear;
      yield* store.clear;
      const read = yield* store.read;

      expect(untouched).toEqual([]);
      expect(secrets.writes).toEqual([
        [SESSION_ID, "a record"],
        [SESSION_ID, ""],
      ]);
      expect(read).toEqual(Option.none());
    }),
);

it.effect(
  "fails a write and a clear that Obsidian's storage refuses, with an error that holds no value",
  () =>
    Effect.gen(function* () {
      const secrets = secretStorage();
      const store = tokenStore(
        {
          getSecret: secrets.getSecret,
          setSecret: (id, secret) => {
            if (secret !== "a record") throw new Error(secret);
            secrets.setSecret(id, secret);
          },
        },
        SESSION_ID,
      );

      const unsaved = yield* Effect.flip(store.write(Redacted.make("refused")));
      yield* store.write(Redacted.make("a record"));
      const uncleared = yield* Effect.flip(store.clear);

      expect(JSON.stringify([unsaved, uncleared])).toBe(
        '[{"_tag":"TokenStoreFailed"},{"_tag":"TokenStoreFailed"}]',
      );
      expect(secrets.held).toEqual({ [SESSION_ID]: "a record" });
    }),
);

function renamableVault(appId: string) {
  const items = new Map<string, unknown>();
  const vault = {
    appId,
    loadLocalStorage: (key: string) =>
      items.get(`${vault.appId}-${key}`) ?? null,
    saveLocalStorage: (key: string, value: unknown) =>
      void items.set(`${vault.appId}-${key}`, value),
    rename: (next: string) => {
      for (const [key, value] of new Map(items)) {
        if (!key.startsWith(`${vault.appId}-`)) continue;
        items.delete(key);
        items.set(next + key.slice(vault.appId.length), value);
      }
      vault.appId = next;
    },
  };
  return vault;
}

it.effect(
  "keeps the session record of a Mobile vault under the same secret after the vault is renamed, so no record is left behind",
  () =>
    Effect.gen(function* () {
      const secrets = secretStorage();
      const vault = renamableVault("documents/Thesis");
      const before = yield* vaultSecretIds({
        appId: vault.appId,
        secrets,
        vault,
      });
      yield* tokenStore(secrets, before.session).write(
        Redacted.make("a record"),
      );

      vault.rename("documents/Thesis 2026");
      const after = yield* vaultSecretIds({
        appId: vault.appId,
        secrets,
        vault,
      });

      expect(after).toEqual(before);
      expect(after.session).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(secrets.held).toEqual({ [before.session]: "a record" });
    }),
);

it.effect("gives each vault its own secrets", () =>
  Effect.gen(function* () {
    const secrets = secretStorage();
    const ids = yield* Effect.forEach(
      ["documents/A", "documents/B"],
      (appId) =>
        vaultSecretIds({ appId, secrets, vault: renamableVault(appId) }),
      { concurrency: 1 },
    );
    expect(
      new Set(ids.flatMap(({ session, revocation }) => [session, revocation]))
        .size,
    ).toBe(4);
  }),
);

it.effect(
  "moves a session record from the secret named after the vault ID to the secret of the vault, and empties the earlier one",
  () =>
    Effect.gen(function* () {
      const secrets = secretStorage({ [SESSION_ID]: "a record" });
      const vault = renamableVault("vault-a");

      const { session } = yield* vaultSecretIds({
        appId: vault.appId,
        secrets,
        vault,
      });

      expect(session).not.toBe(SESSION_ID);
      expect(secrets.held).toEqual({ [SESSION_ID]: "", [session]: "a record" });
      expect(vault.loadLocalStorage(SESSION_SECRET_KEY)).toBe(session);
    }),
);
