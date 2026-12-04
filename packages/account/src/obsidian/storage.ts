import { Effect, Option, Schema } from "effect";

import type { AllVaultsStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { PendingRoute, PendingStore } from "#core/ports.ts";

export const CLOUD_ORIGINS_KEY = "zotlit-cloud-origins";

export const ROUTE_NAMESPACE = "zotlit-auth-route:";
export const VERIFIER_NAMESPACE = "zotlit-auth-verifier:";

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
