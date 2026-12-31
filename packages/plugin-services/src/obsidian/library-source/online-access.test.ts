import type {
  EditAccess,
  LibraryAccess,
  OnlineAccess,
} from "#core/library-source/access.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Redacted, Stream } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { SettledAccess } from "./online-access.ts";
import { ONLINE_ACCESS_KEY, OnlineAccessUnread } from "./online-access.ts";
import type { LibrarySource } from "./tag.ts";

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
  SYNCED,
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
const blocked = (problem: string, last?: OnlineAccess): EditAccess => ({
  kind: "blocked",
  problem,
  ...(last && { last }),
});
const NO_LIBRARY: OnlineAccess = { userID: 42, library: null, groups: {} };

const zoteroOf = (answers: Record<string, OnlineAccess | "offline">) => {
  const asked: string[] = [];
  return {
    answers,
    asked,
    ports: {
      read: ({ apiKey }: { readonly apiKey: Redacted.Redacted<string> }) =>
        Effect.gen(function* () {
          const key = Redacted.value(apiKey);
          asked.push(key);
          yield* settle;
          const answer = answers[key] ?? ("key-refused" as const);
          return answer === "offline"
            ? yield* OnlineAccessUnread.make({ message: answer, cause: null })
            : answer;
        }),
      openKeySettings: Effect.sync(() => {
        asked.push("openKeySettings");
      }),
    },
  };
};

type World = Effect.Success<ReturnType<typeof setup>>;

const reads = Effect.gen(function* () {
  for (let read = 0; read < 5; read++) yield* settle;
});

const visit = ({ idle, setFocus }: World) =>
  Effect.gen(function* () {
    yield* Effect.andThen(setFocus(false), settle);
    yield* Effect.andThen(setFocus(true), settle);
    yield* idle;
    yield* reads;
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

it.effect(
  "asks at each return until Zotero gives the group that needs the access",
  () =>
    Effect.gen(function* () {
      const withoutGroup = accessOf("edit");
      const withGroup = { ...withoutGroup, groups: { 7: "edit" as const } };
      const { answers, ports } = zoteroOf({ [KEY]: withoutGroup });
      const built = yield* setup({
        source: "web-api",
        account: fakeAccountZotero(connectedAs(KEY)),
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      yield* source.checkAccess;
      const told: SettledAccess[] = [];
      yield* source.askAccess(
        (answer) =>
          Effect.sync(() => {
            told.push(answer);
          }),
        { groupID: 7 },
      );
      yield* visit(built);
      answers[KEY] = withGroup;
      yield* visit(built);
      expect(told).toEqual([
        { kind: "known", access: withoutGroup },
        { kind: "known", access: withGroup },
      ]);
    }).pipe(Effect.scoped),
);

const offlineAccount = {
  kind: "unavailable",
  reason: { kind: "offline" },
} as const;

type Happens = (world: {
  readonly built: World;
  readonly account: ReturnType<typeof fakeAccountZotero>;
  readonly answers: Record<string, OnlineAccess | "offline">;
}) => void;

const connectionRefused: Happens = ({ built, account, answers }) => {
  built.behaviour.revoked.add(KEY);
  delete answers[KEY];
  account.held.state = { kind: "refused" };
};

it.effect.each<{
  name: string;
  account: boolean;
  earlier?: Happens;
  happens: Happens;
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
    expected: blocked(
      m.settings_online_problem_key_invalid(),
      accessOf("edit"),
    ),
    told: [blocked(m.settings_online_problem_key_invalid(), accessOf("edit"))],
  },
  {
    name: "Zotero refuses the connection of the account",
    account: true,
    happens: connectionRefused,
    expected: blocked(m.account_zotero_key_refused(), accessOf("edit")),
    told: [blocked(m.account_zotero_key_refused(), accessOf("edit"))],
  },
  {
    name: "the researcher connects again after a sync met a refused connection",
    account: true,
    earlier: ({ built, account, answers }) => {
      built.behaviour.revoked.add(KEY);
      delete answers[KEY];
      account.held.refusals = [{ kind: "refused" }];
    },
    happens: ({ account, answers }) => {
      account.held.state = connectedAs(RENEWED_KEY);
      answers[RENEWED_KEY] = accessOf("edit");
    },
    expected: known("edit"),
    told: [known("edit")],
  },
  {
    name: "a sync met a refused connection, and ZotLit Cloud does not answer",
    account: true,
    earlier: ({ built, account }) => {
      built.behaviour.revoked.add(KEY);
      account.held.refusals = [offlineAccount];
    },
    happens: () => {},
    expected: blocked(
      m.settings_account_load_failed_connection(),
      accessOf("edit"),
    ),
    told: [
      blocked(m.settings_account_load_failed_connection(), accessOf("edit")),
    ],
  },
  {
    name: "the key of the researcher reads no library",
    account: false,
    happens: ({ answers }) => {
      answers[KEY] = NO_LIBRARY;
    },
    expected: blocked(m.settings_online_problem_no_access(), NO_LIBRARY),
    told: [blocked(m.settings_online_problem_no_access(), NO_LIBRARY)],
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
  ({ account: fromAccount, earlier, happens, expected, told }) =>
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
      yield* Effect.forkScoped(source.followAccess);
      yield* until(
        Effect.map(source.access, (now) => expect(now).toEqual(known("edit"))),
      );
      earlier?.({ built, account, answers });
      if (earlier) yield* Effect.exit(source.syncNow);

      const heard: SettledAccess[] = [];
      yield* source.askAccess((access) =>
        Effect.sync(() => {
          heard.push(access);
        }),
      );
      happens({ built, account, answers });
      yield* visit(built);
      expect(heard).toEqual(told);
      yield* visit(built);
      const after = yield* source.access;
      expect(after).toEqual(expected);
      expect(heard).toEqual(told);
      const stored = built.device.loadLocalStorage(ONLINE_ACCESS_KEY);
      const rights =
        after.kind === "known"
          ? after.access
          : after.kind === "blocked"
            ? after.last
            : undefined;
      expect(stored).toEqual(rights ?? accessOf("edit", 99));
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps a refused key refused during each sync and with no network, until Zotero accepts it",
  () =>
    Effect.gen(function* () {
      const { answers, ports } = zoteroOf({ [KEY]: accessOf("edit") });
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        onlineAccess: ports,
      });
      const { behaviour } = built;
      const source = yield* serviceOf(built);
      yield* source.checkAccess;
      yield* Effect.forkScoped(source.followAccess);
      behaviour.revoked.add(KEY);
      yield* Effect.andThen(Effect.exit(source.syncNow), settle);
      const refused = yield* source.access;
      expect(refused.kind).toBe("blocked");

      const seen: EditAccess[] = [];
      yield* Stream.runForEach(source.accessChanges, (now) =>
        Effect.sync(() => {
          seen.push(now);
        }),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const calm = behaviour.status;
      behaviour.refresh = Effect.gen(function* () {
        behaviour.status = { ...calm, syncing: true, syncId: 1 };
        yield* Effect.andThen(built.workers.at(-1)!.refreshing, settle);
        behaviour.status = calm;
        return yield* offline;
      });
      yield* Effect.exit(source.syncNow);
      behaviour.revoked.clear();
      yield* Effect.andThen(Effect.exit(source.syncNow), reads);
      expect(seen).toEqual([refused]);

      behaviour.refresh = Effect.void;
      answers[KEY] = accessOf("no-permission");
      yield* Effect.andThen(source.syncNow, reads);
      expect(seen.at(-1)).toEqual(known("no-permission"));
    }).pipe(Effect.scoped),
);

const syncGroups = (
  { behaviour }: World,
  source: LibrarySource["Service"],
  groupVersions: WebSyncStatus["groupVersions"],
) =>
  Effect.gen(function* () {
    const [personal] = SYNCED.libraries;
    behaviour.status = {
      ...SYNCED,
      libraries: [
        personal!,
        ...Object.keys(groupVersions).map((id) => ({
          ...personal!,
          library: { type: "group" as const, id: Number(id) },
        })),
      ],
      groupVersions,
    };
    yield* Effect.andThen(source.syncNow, reads);
  });

it.effect(
  "gives the access to a group again after the researcher left it and joined it again, and asks Zotero one time for each change",
  () =>
    Effect.gen(function* () {
      const joined = 7;
      const withoutAccess = 8;
      const inGroup: OnlineAccess = {
        ...accessOf("edit"),
        groups: { [joined]: "edit" },
      };
      const { answers, asked, ports } = zoteroOf({ [KEY]: inGroup });
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      const syncWith = (...groupIDs: readonly number[]) =>
        syncGroups(
          built,
          source,
          Object.fromEntries(groupIDs.map((id) => [id, 1])),
        );
      yield* Effect.forkScoped(source.followAccess);
      yield* syncWith(joined, withoutAccess);
      const first = yield* source.access;
      expect(first).toEqual({ kind: "known", access: inGroup });
      const before = asked.length;
      yield* syncWith(joined, withoutAccess);
      expect(asked).toHaveLength(before);

      answers[KEY] = accessOf("edit");
      yield* syncWith(withoutAccess);
      expect(asked).toHaveLength(before);
      yield* source.checkAccess;
      const left = yield* source.access;
      expect(left).toEqual(known("edit"));

      answers[KEY] = "offline";
      yield* syncWith(joined, withoutAccess);
      answers[KEY] = inGroup;
      yield* syncWith(joined, withoutAccess);
      const again = yield* source.access;
      expect(again).toEqual({ kind: "known", access: inGroup });
      const after = asked.length;
      yield* syncWith(joined, withoutAccess);
      expect(asked).toHaveLength(after);
    }).pipe(Effect.scoped),
);

it.effect(
  "follows an administrator who gives the right to edit a group and takes it away, and asks Zotero one time for each change",
  () =>
    Effect.gen(function* () {
      const inGroup = (access: LibraryAccess): OnlineAccess => ({
        ...accessOf("edit"),
        groups: { 7: access },
      });
      const { answers, asked, ports } = zoteroOf({
        [KEY]: inGroup("group-read-only"),
      });
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      yield* Effect.forkScoped(source.followAccess);
      yield* syncGroups(built, source, { 7: 1 });
      const first = yield* source.access;
      expect(first).toEqual({
        kind: "known",
        access: inGroup("group-read-only"),
      });

      const before = asked.length;
      answers[KEY] = inGroup("edit");
      yield* syncGroups(built, source, { 7: 2 });
      const given = yield* source.access;
      expect(given).toEqual({ kind: "known", access: inGroup("edit") });
      for (let sync = 0; sync < 10; sync++)
        yield* syncGroups(built, source, { 7: 2 });
      expect(asked).toHaveLength(before + 1);

      answers[KEY] = "offline";
      yield* syncGroups(built, source, { 7: 3 });
      const failed = asked.length;
      answers[KEY] = inGroup("group-read-only");
      yield* syncGroups(built, source, { 7: 3 });
      const taken = yield* source.access;
      expect(taken).toEqual({
        kind: "known",
        access: inGroup("group-read-only"),
      });
      expect(asked).toHaveLength(failed + 1);
    }).pipe(Effect.scoped),
);

it.effect(
  "numbers each answer about the access, and starts a new era only with a changed group",
  () =>
    Effect.gen(function* () {
      const { answers, ports } = zoteroOf({ [KEY]: accessOf("edit") });
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      yield* Effect.forkScoped(source.followAccess);
      yield* syncGroups(built, source, { 7: 1 });
      const first = yield* source.checkAccess;
      const second = yield* source.checkAccess;
      expect(second).toEqual({ ...first!, serial: first!.serial + 1 });

      yield* syncGroups(built, source, { 7: 2 });
      const [told] = yield* Stream.runCollect(
        Stream.take(source.accessAnswers, 1),
      );
      expect(told).toEqual({
        ...second!,
        serial: second!.serial + 1,
        era: second!.era + 1,
      });

      answers[KEY] = "offline";
      const failed = yield* source.checkAccess;
      expect(failed).toBeNull();
    }).pipe(Effect.scoped),
);

it.effect(
  "takes the renewed key of the account when Zotero refuses the old one in a check",
  () =>
    Effect.gen(function* () {
      const account = fakeAccountZotero(connectedAs(KEY));
      const { answers, ports } = zoteroOf({ [KEY]: accessOf("edit") });
      const built = yield* setup({
        source: "web-api",
        account,
        onlineAccess: ports,
      });
      const source = yield* serviceOf(built);
      yield* source.checkAccess;
      delete answers[KEY];
      answers[RENEWED_KEY] = accessOf("no-permission");
      account.service.renew = () =>
        Effect.sync(() => (account.held.state = connectedAs(RENEWED_KEY)));
      yield* source.checkAccess;
      const renewed = yield* source.access;
      expect(renewed).toEqual(known("no-permission"));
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

const READS_GROUP: OnlineAccess = {
  ...accessOf("edit"),
  groups: { 7: "group-read-only" },
};

it.effect.each<{
  name: string;
  firstKey: string;
  atStart: EditAccess;
  refused: EditAccess;
}>([
  {
    name: "keeps the last rights of the researcher",
    firstKey: KEY,
    atStart: { kind: "known", access: READS_GROUP },
    refused: blocked(m.settings_online_problem_key_invalid(), READS_GROUP),
  },
  {
    name: "takes no rights of another Zotero user",
    firstKey: OTHER_KEY,
    atStart: { kind: "unknown" },
    refused: blocked(m.settings_online_problem_key_invalid()),
  },
])(
  "after a restart with a refused key, $name",
  ({ firstKey, atStart, refused }) =>
    Effect.gen(function* () {
      const { answers, ports } = zoteroOf({
        [KEY]: READS_GROUP,
        [OTHER_KEY]: { ...READS_GROUP, userID: 99 },
      });
      const { device, replica } = yield* Effect.scoped(
        Effect.gen(function* () {
          const built = yield* setup({
            source: "web-api",
            key: firstKey,
            onlineAccess: ports,
          });
          const source = yield* serviceOf(built);
          yield* source.checkAccess;
          delete answers[firstKey];
          yield* source.checkAccess;
          return built;
        }),
      );

      delete answers[KEY];
      const restarted = yield* setup({
        device,
        replica,
        key: KEY,
        onlineAccess: ports,
      });
      const source = yield* serviceOf(restarted);
      const first = yield* source.access;
      expect(first).toEqual(atStart);
      yield* source.checkAccess;
      const after = yield* source.access;
      expect(after).toEqual(refused);
    }).pipe(Effect.scoped),
);
