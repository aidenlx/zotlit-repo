import { Effect, Option, Redacted, Schema } from "effect";
import type { SecretStorage } from "obsidian";

import type { AllVaultsStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import {
  PendingRoute,
  PendingStore,
  TokenStore,
  TokenStoreFailed,
} from "#core/ports.ts";

export const CLOUD_ORIGINS_KEY = "zotlit-cloud-origins";

export const ROUTE_NAMESPACE = "zotlit-auth-route:";
export const VERIFIER_NAMESPACE = "zotlit-auth-verifier:";

export const SESSION_SECRET_ID = "zotlit-cloud-session";

const RouteText = Schema.fromJsonString(PendingRoute);
const decodeRoute = Schema.decodeUnknownOption(RouteText);
const encodeRoute = Schema.encodeEffect(RouteText);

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
    verifier: Effect.fn("PendingStore.verifier")((state) =>
      Effect.sync(() => {
        const verifier = vault.loadLocalStorage(VERIFIER_NAMESPACE + state);
        return typeof verifier === "string"
          ? Option.some(verifier)
          : Option.none();
      }),
    ),
    begin: Effect.fn("PendingStore.begin")(function* (route, verifier) {
      const text = yield* encodeRoute(route);
      allVaults.set(route.state, text);
      vault.saveLocalStorage(VERIFIER_NAMESPACE + route.state, verifier);
    }, cannotFail("A route record is a struct of JSON values")),
    end: Effect.fn("PendingStore.end")((state) =>
      Effect.sync(() => {
        vault.saveLocalStorage(VERIFIER_NAMESPACE + state, null);
        allVaults.remove(state);
      }),
    ),
  });
}

export function tokenStore(
  secrets: Pick<SecretStorage, "getSecret" | "setSecret">,
): TokenStore["Service"] {
  const held = () => secrets.getSecret(SESSION_SECRET_ID) ?? "";
  const set = (record: string) =>
    Effect.try({
      try: () => {
        secrets.setSecret(SESSION_SECRET_ID, record);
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
