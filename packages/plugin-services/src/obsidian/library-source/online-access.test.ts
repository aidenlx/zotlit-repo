import { expect, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";

import type {
  EditAccess,
  LibraryAccess,
  OnlineAccess,
  SettledAccess,
} from "./online-access.ts";
import { ONLINE_ACCESS_KEY, OnlineAccessUnread } from "./online-access.ts";

import {
  connectedAs,
  fakeAccountZotero,
  KEY,
  offline,
  OTHER_KEY,
  RENEWED_KEY,
  SECRET_NAME,
  serviceOf,
  settle,
  setup,
  until,
} from "#__fixtures__/library-source.ts";

const accessOf = (access: LibraryAccess, userID = 42): OnlineAccess => ({
  userID,
  library: { access, notes: true },
  groups: {},
});
const known = (access: LibraryAccess): EditAccess => ({
  kind: "known",
  access: accessOf(access),
});
const blocked = (problem: string): EditAccess => ({ kind: "blocked", problem });

const zoteroOf = (answers: Record<string, OnlineAccess | "offline">) => {
  const asked: string[] = [];
  return {
    answers,
    asked,
    ports: {
      read: ({ apiKey }: { readonly apiKey: Redacted.Redacted<string> }) =>
        Effect.suspend(() => {
          const key = Redacted.value(apiKey);
          asked.push(key);
          const answer = answers[key] ?? ("key-refused" as const);
          return answer === "offline"
            ? Effect.fail(
                OnlineAccessUnread.make({ message: answer, cause: null }),
              )
            : Effect.succeed(answer);
        }),
      openKeySettings: Effect.sync(() => {
        asked.push("openKeySettings");
      }),
    },
  };
};

type World = Effect.Success<ReturnType<typeof setup>>;

const visit = ({ idle, setFocus }: World) =>
  Effect.gen(function* () {
    yield* Effect.andThen(setFocus(false), settle);
    yield* Effect.andThen(setFocus(true), settle);
    yield* idle;
  });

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
      const source = yield* serviceOf(built);
      expect(zotero.asked).toEqual([]);

      const told: (LibraryAccess | undefined)[] = [];
      yield* source.askAccess((answer) =>
        Effect.sync(() => {
          told.push(
            answer.kind === "known" ? answer.access.library?.access : undefined,
          );
        }),
      );
      expect(account.asked.at(-1)).toBe("openAccessPage");
      yield* visit(built);
      yield* visit(built);
      expect(told).toEqual(["no-permission"]);

      delete zotero.answers[KEY];
      zotero.answers[RENEWED_KEY] = accessOf("edit");
      account.held.state = connectedAs(RENEWED_KEY);
      yield* visit(built);
      yield* until(
        Effect.sync(() => expect(told).toEqual(["no-permission", "edit"])),
      );
      const reads = zotero.asked.length;
      yield* visit(built);
      expect(zotero.asked).toHaveLength(reads);
      const current = yield* source.access;
      expect(current).toEqual(known("edit"));
    }).pipe(Effect.scoped),
);

const offlineAccount = {
  kind: "unavailable",
  reason: { kind: "offline" },
} as const;

it.effect.each<{
  name: string;
  account: boolean;
  happens: (world: {
    readonly built: World;
    readonly account: ReturnType<typeof fakeAccountZotero>;
    readonly answers: Record<string, OnlineAccess | "offline">;
  }) => void;
  expected: EditAccess;
  told: readonly EditAccess[];
}>([
  {
    name: "Zotero refuses the key of the researcher",
    account: false,
    happens: ({ built, answers }) => {
      built.behaviour.revoked.add(KEY);
      delete answers[KEY];
    },
    expected: blocked(m.settings_online_problem_key_invalid()),
    told: [blocked(m.settings_online_problem_key_invalid())],
  },
  {
    name: "Zotero refuses the connection of the account",
    account: true,
    happens: ({ built, account, answers }) => {
      built.behaviour.revoked.add(KEY);
      delete answers[KEY];
      account.held.state = { kind: "refused" };
    },
    expected: blocked(m.account_zotero_key_refused()),
    told: [blocked(m.account_zotero_key_refused())],
  },
  {
    name: "the key of the researcher is one of another Zotero user",
    account: false,
    happens: ({ built }) => {
      built.secrets.set(SECRET_NAME, OTHER_KEY);
    },
    expected: blocked(m.settings_online_problem_account_changed()),
    told: [blocked(m.settings_online_problem_account_changed())],
  },
  {
    name: "the account has the connection of another Zotero user",
    account: true,
    happens: ({ account }) => {
      account.held.state = connectedAs(OTHER_KEY);
    },
    expected: blocked(m.settings_online_status_other_user()),
    told: [blocked(m.settings_online_status_other_user())],
  },
  {
    name: "Zotero does not answer",
    account: false,
    happens: ({ built, answers }) => {
      built.behaviour.refresh = offline;
      answers[KEY] = "offline";
    },
    expected: known("edit"),
    told: [],
  },
  {
    name: "ZotLit Cloud does not answer",
    account: true,
    happens: ({ account }) => {
      account.held.state = offlineAccount;
    },
    expected: known("edit"),
    told: [],
  },
])(
  "after edit access, gives and tells the access that is true when $name",
  ({ account: fromAccount, happens, expected, told }) =>
    Effect.gen(function* () {
      const account = fakeAccountZotero(connectedAs(KEY));
      const { answers, ports } = zoteroOf({
        [KEY]: accessOf("edit"),
        [OTHER_KEY]: accessOf("edit", 99),
      });
      const built = yield* setup({
        source: "web-api",
        ...(fromAccount ? { account } : { key: KEY }),
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      yield* source.checkAccess;
      const before = yield* source.access;
      expect(before).toEqual(known("edit"));

      const heard: SettledAccess[] = [];
      yield* source.askAccess((access) =>
        Effect.sync(() => {
          heard.push(access);
        }),
      );
      happens({ built, account, answers });
      yield* visit(built);
      yield* visit(built);
      const after = yield* source.access;
      expect(after).toEqual(expected);
      expect(heard).toEqual(told);
    }).pipe(Effect.scoped),
);

it.effect(
  "learns from the sync after a refused read which step is next, and forgets the access",
  () =>
    Effect.gen(function* () {
      const { answers, ports } = zoteroOf({ [KEY]: accessOf("edit") });
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      yield* source.checkAccess;
      built.behaviour.revoked.add(KEY);
      delete answers[KEY];
      yield* source.checkAccess;
      const refused = yield* source.access;
      expect(refused.kind).toBe("blocked");
      expect(built.device.loadLocalStorage(ONLINE_ACCESS_KEY)).toBeNull();
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the last access for a start with no network, and removes it with the library",
  () =>
    Effect.gen(function* () {
      const zotero = zoteroOf({ [KEY]: accessOf("edit") });
      const account = fakeAccountZotero(connectedAs(KEY));
      const built = yield* setup({
        source: "web-api",
        account,
        onlineAccess: zotero.ports,
      });
      const source = yield* serviceOf(built);
      const unasked = yield* source.access;
      expect(unasked).toEqual({ kind: "unknown" });
      yield* source.checkAccess;

      const { device, replica } = built;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const restarted = yield* setup({
            device,
            replica,
            account: fakeAccountZotero(offlineAccount),
          });
          const next = yield* serviceOf(restarted);
          const stored = yield* next.access;
          expect(stored).toEqual(known("edit"));
        }),
      );

      yield* source.removeData;
      expect(device.loadLocalStorage(ONLINE_ACCESS_KEY)).toBeNull();
    }).pipe(Effect.scoped),
);
