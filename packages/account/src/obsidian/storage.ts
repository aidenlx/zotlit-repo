import { Effect, Equal, Option, Redacted, Schema } from "effect";
import type { SecretStorage } from "obsidian";

import type { AllVaultsStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { Transaction } from "#core/oauth.ts";
import { PendingRoute, PendingStore, TokenStore } from "#core/ports.ts";

export const CLOUD_ORIGINS_KEY = "zotlit-cloud-origins";

export const ROUTE_NAMESPACE = "zotlit-auth-route:";
export const TRANSACTION_NAMESPACE = "zotlit-auth-transaction:";

export const SESSION_SECRET_KEY = "zotlit-cloud-session-secret";

const SESSION_SECRET_PREFIX = "zotlit-cloud-session-";
const REVOCATION_SECRET_PREFIX = "zotlit-cloud-revoke-";
const VAULT_DIGEST_BYTES = 16;
const SESSION_SECRET_ID = /^zotlit-cloud-session-[0-9a-f]{32}$/;

const hexText = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export interface VaultSecretIds {
  readonly session: string;
  readonly revocation: string;
}

const secretIdsOf = (suffix: string): VaultSecretIds => ({
  session: SESSION_SECRET_PREFIX + suffix,
  revocation: REVOCATION_SECRET_PREFIX + suffix,
});

export const vaultSecretIds = (vault: {
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
}): Effect.Effect<VaultSecretIds> =>
  Effect.sync(() => {
    const kept = vault.loadLocalStorage(SESSION_SECRET_KEY);
    if (typeof kept === "string" && SESSION_SECRET_ID.test(kept))
      return secretIdsOf(kept.slice(SESSION_SECRET_PREFIX.length));
    const ids = secretIdsOf(
      hexText(crypto.getRandomValues(new Uint8Array(VAULT_DIGEST_BYTES))),
    );
    vault.saveLocalStorage(SESSION_SECRET_KEY, ids.session);
    return ids;
  });

const RouteText = Schema.fromJsonString(PendingRoute);
const decodeRoute = Schema.decodeUnknownOption(RouteText);
const encodeRoute = Schema.encodeEffect(RouteText);
const TransactionText = Schema.fromJsonString(Transaction);
const decodeTransaction = Schema.decodeUnknownOption(TransactionText);
const encodeTransaction = Schema.encodeEffect(TransactionText);

interface PendingStorage {
  readonly allVaults: AllVaultsStorage;
  readonly vault: {
    loadLocalStorage(key: string): unknown;
    saveLocalStorage(key: string, value: unknown): void;
  };
}

export function pendingStore({
  allVaults,
  vault,
}: PendingStorage): PendingStore["Service"] {
  return PendingStore.of({
    routes: Effect.sync(() =>
      allVaults
        .keys()
        .flatMap((key) => Option.toArray(decodeRoute(allVaults.get(key)))),
    ).pipe(Effect.withSpan("PendingStore.routes")),
    route: Effect.fn("PendingStore.route")((state) =>
      Effect.sync(() => decodeRoute(allVaults.get(state))),
    ),
    transaction: Effect.fn("PendingStore.transaction")((state) =>
      Effect.sync(() =>
        decodeTransaction(
          vault.loadLocalStorage(TRANSACTION_NAMESPACE + state),
        ),
      ),
    ),
    begin: Effect.fn("PendingStore.begin")(function* (route, transaction) {
      const text = yield* encodeRoute(route);
      const held = yield* encodeTransaction(transaction);
      allVaults.set(route.state, text);
      vault.saveLocalStorage(TRANSACTION_NAMESPACE + route.state, held);
    }, cannotFail("A route record and a transaction are structs of JSON values")),
    withdraw: Effect.fn("PendingStore.withdraw")(function* (state) {
      vault.saveLocalStorage(TRANSACTION_NAMESPACE + state, null);
      const route = decodeRoute(allVaults.get(state));
      if (Option.isNone(route)) return;
      const text = yield* encodeRoute({ ...route.value, withdrawn: true });
      allVaults.set(state, text);
    }, cannotFail("A route record is a struct of JSON values")),
    end: Effect.fn("PendingStore.end")((state) =>
      Effect.sync(() => {
        vault.saveLocalStorage(TRANSACTION_NAMESPACE + state, null);
        allVaults.remove(state);
      }),
    ),
  });
}

const NO_RECORD = Redacted.make("");

export function tokenStore(
  secrets: Pick<SecretStorage, "getSecret" | "setSecret">,
  id: string,
): TokenStore["Service"] {
  const held = () => Redacted.make(secrets.getSecret(id) ?? "");
  const set = (record: string) =>
    Effect.sync(() => {
      secrets.setSecret(id, record);
    });
  return TokenStore.of({
    read: Effect.sync(() => {
      const record = held();
      return Equal.equals(record, NO_RECORD)
        ? Option.none()
        : Option.some(record);
    }).pipe(Effect.withSpan("TokenStore.read")),
    write: Effect.fn("TokenStore.write")((record) =>
      set(Redacted.value(record)),
    ),
    clear: Effect.suspend(() =>
      Equal.equals(held(), NO_RECORD) ? Effect.void : set(""),
    ).pipe(Effect.withSpan("TokenStore.clear")),
  });
}
