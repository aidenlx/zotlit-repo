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

export const SESSION_SECRET_KEY = "zotlit-cloud-session-secret";

const SESSION_SECRET_PREFIX = "zotlit-cloud-session-";
const REVOCATION_SECRET_PREFIX = "zotlit-cloud-revoke-";
const VAULT_DIGEST_BYTES = 16;
const SESSION_SECRET_ID = /^zotlit-cloud-session-[0-9a-f]{32}$/;

const hexText = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const sessionSecretId = (vaultId: string): Effect.Effect<string> =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(vaultId)),
  ).pipe(
    Effect.map(
      (digest) =>
        SESSION_SECRET_PREFIX +
        hexText(new Uint8Array(digest, 0, VAULT_DIGEST_BYTES)),
    ),
  );

export interface VaultSecretIds {
  readonly session: string;
  readonly revocation: string;
}

const secretIdsOf = (suffix: string): VaultSecretIds => ({
  session: SESSION_SECRET_PREFIX + suffix,
  revocation: REVOCATION_SECRET_PREFIX + suffix,
});

interface VaultSecrets {
  readonly appId: string;
  readonly secrets: Pick<SecretStorage, "getSecret" | "setSecret">;
  readonly vault: {
    loadLocalStorage(key: string): unknown;
    saveLocalStorage(key: string, value: unknown): void;
  };
}

const moveVaultIdSession = ({
  appId,
  secrets,
  session,
}: Omit<VaultSecrets, "vault"> & { readonly session: string }) =>
  Effect.map(sessionSecretId(appId), (earlier) => {
    const record = secrets.getSecret(earlier) ?? "";
    if (record === "") return;
    secrets.setSecret(session, record);
    secrets.setSecret(earlier, "");
  });

export const vaultSecretIds = ({
  appId,
  secrets,
  vault,
}: VaultSecrets): Effect.Effect<VaultSecretIds> =>
  Effect.gen(function* () {
    const kept = vault.loadLocalStorage(SESSION_SECRET_KEY);
    if (typeof kept === "string" && SESSION_SECRET_ID.test(kept))
      return secretIdsOf(kept.slice(SESSION_SECRET_PREFIX.length));
    const ids = secretIdsOf(
      hexText(crypto.getRandomValues(new Uint8Array(VAULT_DIGEST_BYTES))),
    );
    yield* moveVaultIdSession({ appId, secrets, session: ids.session });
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
