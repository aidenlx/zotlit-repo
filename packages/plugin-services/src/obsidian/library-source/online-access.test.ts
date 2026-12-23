import { expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";

import type { LibraryAccess, OnlineAccess } from "./online-access.ts";
import { ONLINE_ACCESS_KEY } from "./online-access.ts";

import {
  connectedAs,
  fakeAccountZotero,
  KEY,
  OTHER_KEY,
  serviceOf,
  settle,
  setup,
  until,
} from "#__fixtures__/library-source.ts";

const accessOf = (access: LibraryAccess): OnlineAccess => ({
  userID: 42,
  library: { access, notes: true },
  groups: {},
});

/** Zotero refuses each key that `answers` does not name. */
const zoteroOf = (answers: Record<string, OnlineAccess>) => {
  const asked: string[] = [];
  return {
    answers,
    asked,
    ports: {
      read: ({ apiKey }: { readonly apiKey: Redacted.Redacted<string> }) =>
        Effect.sync(() => {
          const key = Redacted.value(apiKey);
          asked.push(key);
          return answers[key] ?? ("key-refused" as const);
        }),
      openKeySettings: Effect.sync(() => {
        asked.push("openKeySettings");
      }),
    },
  };
};

it.effect(
  "opens the page for edit access, tells each new answer one time at the returns, and reads nothing after Zotero gave the access",
  () =>
    Effect.gen(function* () {
      const account = fakeAccountZotero(connectedAs(KEY));
      const zotero = zoteroOf({ [KEY]: accessOf("no-permission") });
      const built = yield* setup({
        source: "web-api",
        account,
        onlineAccess: zotero.ports,
      });
      const { access } = yield* serviceOf(built);
      expect(zotero.asked).toEqual([]);

      const told: (LibraryAccess | undefined)[] = [];
      yield* access.ask((answer) =>
        Effect.sync(() => {
          told.push(answer.library?.access);
        }),
      );
      expect(account.asked.at(-1)).toBe("openAccessPage");
      const visit = Effect.gen(function* () {
        yield* Effect.andThen(built.setFocus(false), settle);
        yield* Effect.andThen(built.setFocus(true), settle);
        yield* built.idle;
      });
      yield* visit;
      yield* visit;
      expect(told).toEqual(["no-permission"]);

      delete zotero.answers[KEY];
      zotero.answers[OTHER_KEY] = accessOf("edit");
      account.held.state = connectedAs(OTHER_KEY, 42);
      yield* visit;
      yield* until(
        Effect.sync(() => expect(told).toEqual(["no-permission", "edit"])),
      );
      const reads = zotero.asked.length;
      yield* visit;
      expect(zotero.asked).toHaveLength(reads);
      const current = yield* access.current;
      expect(current).toEqual(accessOf("edit"));
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the last access for a start with no network, and removes it with the library",
  () =>
    Effect.gen(function* () {
      const zotero = zoteroOf({ [KEY]: accessOf("edit") });
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        onlineAccess: zotero.ports,
      });
      const source = yield* serviceOf(built);
      const unasked = yield* source.access.current;
      expect(unasked).toBeNull();
      yield* source.access.check;

      const { device, replica } = built;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const restarted = yield* setup({ device, replica });
          const next = yield* serviceOf(restarted);
          const stored = yield* next.access.current;
          expect(stored).toEqual(accessOf("edit"));
        }),
      );

      yield* source.removeData;
      const removed = yield* source.access.current;
      expect(removed).toBeNull();
      expect(device.loadLocalStorage(ONLINE_ACCESS_KEY)).toBeNull();
    }).pipe(Effect.scoped),
);
