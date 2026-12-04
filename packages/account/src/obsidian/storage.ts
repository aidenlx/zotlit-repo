import { Effect, Option, Redacted, Schema } from "effect";
import type { SecretStorage } from "obsidian";

import type { AllVaultsStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { Transaction } from "#core/oauth.ts";
import {
  PendingRoute,
  PendingStore,
  TokenStore,
  TokenStoreFailed,
} from "#core/ports.ts";

export const CLOUD_ORIGINS_KEY = "zotlit-cloud-origins";

export const ROUTE_NAMESPACE = "zotlit-auth-route:";
export const TRANSACTION_NAMESPACE = "zotlit-auth-transaction:";

const SESSION_SECRET_PREFIX = "zotlit-cloud-session-";
const VAULT_DIGEST_BYTES = 16;

export const sessionSecretId = (vaultId: string): Effect.Effect<string> =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(vaultId)),
  ).pipe(
    Effect.map(
      (digest) =>
        SESSION_SECRET_PREFIX +
        Array.from(new Uint8Array(digest, 0, VAULT_DIGEST_BYTES), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join(""),
    ),
  );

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
    end: Effect.fn("PendingStore.end")((state) =>
      Effect.sync(() => {
        vault.saveLocalStorage(TRANSACTION_NAMESPACE + state, null);
        allVaults.remove(state);
      }),
    ),
  });
}

export function tokenStore(
  secrets: Pick<SecretStorage, "getSecret" | "setSecret">,
  id: string,
): TokenStore["Service"] {
  const held = () => secrets.getSecret(id) ?? "";
  const set = (record: string) =>
    Effect.try({
      try: () => {
        secrets.setSecret(id, record);
      },
      catch: () => TokenStoreFailed.make({}),
    });
  return TokenStore.of({
    read: Effect.sync(() => {
      const record = held();
      return record === "" ? Option.none() : Option.some(Redacted.make(record));
    }).pipe(Effect.withSpan("TokenStore.read")),
    write: Effect.fn("TokenStore.write")((record) =>
      set(Redacted.value(record)),
    ),
    clear: Effect.suspend(() => (held() === "" ? Effect.void : set(""))).pipe(
      Effect.withSpan("TokenStore.clear"),
    ),
  });
}
