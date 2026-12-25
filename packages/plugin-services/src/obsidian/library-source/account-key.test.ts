import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";

import type { AccountZoteroState } from "@zotlit/obsidian-kit/account-zotero.ts";

import { CONSENTED_ACCOUNT_KEY } from "./consent.ts";
import type { LibrarySource } from "./service.ts";
import type { OnlineLibraryStatus } from "./status.ts";
import { LIBRARY_SOURCE_KEY, WEB_API_KEY_SECRET_KEY } from "./storage-keys.ts";

import {
  connectedAs,
  FailingDeviceStorage,
  fakeAccountZotero,
  KEY,
  OTHER_KEY,
  replicaOf,
  SECRET_NAME,
  serviceOf,
  settle,
  setup,
  SYNCED,
  until,
} from "#__fixtures__/library-source.ts";

type Built = Effect.Success<ReturnType<typeof setup>>;

const OFFLINE: AccountZoteroState = {
  kind: "unavailable",
  reason: { kind: "offline" },
};
const SIGNED_OUT: AccountZoteroState = { kind: "signed-out" };

const deviceOf = (consented: number | null = null) => {
  const device = new FailingDeviceStorage();
  device.saveLocalStorage(LIBRARY_SOURCE_KEY, "web-api");
  if (consented !== null)
    device.saveLocalStorage(CONSENTED_ACCOUNT_KEY, consented);
  return device;
};

const keysOf = ({ workers }: Built) =>
  workers.flatMap(({ configs }) =>
    configs.map(({ apiKey }) => (apiKey ? Redacted.value(apiKey) : null)),
  );

const refreshes = ({ workers }: Built) =>
  workers.flatMap(({ calls }) => calls.filter((call) => call === "Refresh"))
    .length;

const expectStatus = (
  source: LibrarySource["Service"],
  expected: Partial<OnlineLibraryStatus>,
) =>
  Effect.map(source.view, ({ status }) =>
    expect(status).toMatchObject(expected),
  );

const expectNoAccess = (source: LibrarySource["Service"]) =>
  Effect.map(source.webApi, (access) => expect(access).toBeNull());

/** A device that synced with the account in an earlier app start. */
const syncedDevice = Effect.fn(function* (key: string) {
  const device = deviceOf();
  const replica = { account: undefined, locale: null, committed: false };
  yield* Effect.scoped(
    setup({ device, replica, account: fakeAccountZotero(connectedAs(key)) }),
  );
  return { device, replica };
});

it.effect(
  "syncs with the key of the account when this vault chose no key, also when the keychain holds the key of another vault, and stores the key nowhere",
  () =>
    Effect.gen(function* () {
      const device = deviceOf();
      const replica = { account: undefined, locale: null, committed: false };
      const account = fakeAccountZotero(connectedAs(KEY));
      const built = yield* setup({ device, replica, account, key: OTHER_KEY });
      const source = yield* serviceOf(built);

      const access = yield* source.webApi;
      expect(built.secrets.get(SECRET_NAME)).toBe(OTHER_KEY);
      expect(replica).toMatchObject({ account: 42, committed: true });
      expect(access && Redacted.value(access.apiKey)).toBe(KEY);
      expect(new Set(keysOf(built))).toEqual(new Set([KEY]));
      const { status } = yield* source.view;
      expect(
        JSON.stringify([device.writes, [...device.values.values()], status]),
      ).not.toContain(KEY);
    }).pipe(Effect.scoped),
);

it.effect("asks the account for nothing while the device has its own key", () =>
  Effect.gen(function* () {
    const account = fakeAccountZotero(connectedAs(OTHER_KEY));
    const built = yield* setup({ source: "web-api", key: KEY, account });
    const source = yield* serviceOf(built);
    const access = yield* source.webApi;
    yield* source.syncNow;
    expect(access && Redacted.value(access.apiKey)).toBe(KEY);
    expect(new Set(keysOf(built))).toEqual(new Set([KEY]));
    expect(account.asked).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "uses the account when the keychain no longer holds the chosen secret, and the secret again when it is back",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      device.saveLocalStorage(WEB_API_KEY_SECRET_KEY, SECRET_NAME);
      const account = fakeAccountZotero(SIGNED_OUT);
      const built = yield* setup({ device, replica, account });
      const source = yield* serviceOf(built);
      yield* expectStatus(source, {
        kind: "no-key",
        hidden: true,
        signIn: true,
        keyGone: true,
      });

      yield* account.change(connectedAs(KEY));
      yield* until(
        expectStatus(source, { kind: "running", fromAccount: true }),
      );

      built.secrets.set(SECRET_NAME, KEY);
      yield* source.syncNow;
      yield* expectStatus(source, { kind: "running", fromAccount: false });
    }).pipe(Effect.scoped),
);

it.effect(
  "opens the stored library before the account answers, keeps it open with the reason while there is no network, and syncs when the key arrives",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      const account = fakeAccountZotero(connectedAs(KEY));
      const answer = yield* Deferred.make<AccountZoteroState>();
      account.held.answer = Deferred.await(answer);
      const built = yield* setup({
        device,
        replica,
        account,
        startUnawaited: true,
      });
      const source = yield* serviceOf(built);
      yield* until(expectStatus(source, { kind: "running" }));
      expect(keysOf(built)).toEqual([null]);

      yield* Deferred.succeed(answer, OFFLINE);
      yield* built.idle;
      yield* expectStatus(source, {
        kind: "running",
        withoutKey: OFFLINE,
      });
      expect(refreshes(built)).toBe(0);

      account.held.answer = undefined;
      yield* source.syncNow;
      expect(keysOf(built).at(-1)).toBe(KEY);
      expect(refreshes(built)).toBe(1);
      yield* expectStatus(source, {
        kind: "running",
        withoutKey: null,
      });
      expect(built.workers).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "names the reason and opens nothing when the account gives no key and no library is stored",
  () =>
    Effect.gen(function* () {
      const account = fakeAccountZotero({ kind: "not-connected" });
      const built = yield* setup({ device: deviceOf(), account });
      const source = yield* serviceOf(built);
      yield* expectStatus(source, {
        kind: "no-account-key",
        state: { kind: "not-connected" },
      });
      expect(built.workers).toEqual([]);
      yield* expectNoAccess(source);

      account.held.state = connectedAs(KEY);
      yield* source.syncNow;
      expect(refreshes(built)).toBeGreaterThan(0);
      yield* expectStatus(source, { kind: "running" });
    }).pipe(Effect.scoped),
);

it.effect("syncs with the new key after Zotero refused the old one", () =>
  Effect.gen(function* () {
    const { device, replica } = yield* syncedDevice(KEY);
    const account = fakeAccountZotero(connectedAs(KEY));
    account.held.refusals.push({
      ...connectedAs(OTHER_KEY),
      userId: 42,
    } as AccountZoteroState);
    const built = yield* setup({
      device,
      replica,
      account,
      revoked: KEY,
    });
    expect(account.asked.filter((call) => call !== "current")).toEqual([
      "reportRefused",
    ]);
    expect(keysOf(built)).toEqual([null, KEY, OTHER_KEY]);
  }).pipe(Effect.scoped),
);

it.effect(
  "keeps the stored library open and sends Zotero nothing more after the account confirms the refusal",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      const account = fakeAccountZotero(connectedAs(KEY));
      account.held.refusals.push(connectedAs(KEY), { kind: "refused" });
      const built = yield* setup({
        device,
        replica,
        account,
        revoked: KEY,
      });
      const source = yield* serviceOf(built);
      expect(refreshes(built)).toBe(2);
      yield* expectStatus(source, {
        kind: "running",
        withoutKey: { kind: "refused" },
      });
      expect(built.workers[0]!.stopped).toBe(false);

      yield* TestClock.adjust("3 hours");
      yield* built.idle;
      expect(refreshes(built)).toBe(2);
      expect(
        account.asked.filter((call) => call === "reportRefused"),
      ).toHaveLength(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "hides the library at sign-out with its data kept, and opens it again for the same Zotero user",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      const account = fakeAccountZotero(connectedAs(KEY));
      const built = yield* setup({ device, replica, account });
      const source = yield* serviceOf(built);

      yield* account.change(SIGNED_OUT);
      yield* until(
        Effect.gen(function* () {
          yield* expectStatus(source, {
            kind: "no-key",
            hidden: true,
            signIn: true,
          });
          expect(built.workers[0]!.stopped).toBe(true);
        }),
      );
      expect(built.removed).toEqual([]);
      expect(replica).toMatchObject({ account: 42, committed: true });

      yield* account.change(connectedAs(KEY));
      yield* until(expectStatus(source, { kind: "running" }));
      expect(built.removed).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the library closed for a new sign-in with no Zotero connection, also after a restart",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      const notConnected = {
        kind: "no-account-key",
        state: { kind: "not-connected" },
      } as const;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const account = fakeAccountZotero(connectedAs(KEY));
          const built = yield* setup({ device, replica, account });
          const source = yield* serviceOf(built);
          yield* account.change({ kind: "not-connected" });
          yield* until(
            Effect.gen(function* () {
              yield* expectStatus(source, notConnected);
              expect(built.workers[0]!.stopped).toBe(true);
            }),
          );
        }),
      );
      const account = fakeAccountZotero({ kind: "not-connected" });
      const built = yield* setup({ device, replica, account });
      const source = yield* serviceOf(built);
      yield* expectStatus(source, notConnected);
      expect(built.workers).toEqual([]);
      expect(replica).toMatchObject({ account: 42, committed: true });
    }).pipe(Effect.scoped),
);

it.effect(
  "asks a signed-in researcher for the chosen key and not for a sign-in when its secret is empty",
  () =>
    Effect.gen(function* () {
      const built = yield* setup({
        source: "web-api",
        key: KEY,
        account: fakeAccountZotero(connectedAs(KEY)),
      });
      const source = yield* serviceOf(built);
      built.secrets.set(SECRET_NAME, "");
      yield* Effect.flip(source.syncNow);
      expect((yield* source.view).status).toEqual({
        kind: "no-key",
        hidden: true,
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the library of another Zotero user closed, also after a restart with no network, until its data is replaced",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const account = fakeAccountZotero(connectedAs(KEY));
          const built = yield* setup({ device, replica, account });
          const source = yield* serviceOf(built);
          yield* account.change(SIGNED_OUT);
          yield* account.change(connectedAs(OTHER_KEY));
          yield* until(
            Effect.gen(function* () {
              yield* expectStatus(source, {
                kind: "other-user",
                accountUserID: 99,
              });
              expect(built.workers.every(({ stopped }) => stopped)).toBe(true);
            }),
          );
        }),
      );
      expect(replica.account).toBe(42);

      const account = fakeAccountZotero(OFFLINE);
      const built = yield* setup({ device, replica, account });
      const source = yield* serviceOf(built);
      yield* expectStatus(source, {
        kind: "no-account-key",
        state: OFFLINE,
      });
      expect(built.workers).toEqual([]);

      account.held.state = connectedAs(OTHER_KEY);
      yield* Effect.flip(source.syncNow);
      expect((yield* source.view).actions.replace).toBe(99);
      expect(built.workers).toEqual([]);

      yield* source.replaceData(99);
      yield* built.idle;
      expect(built.removed).toEqual(["/zotlit/test-vault"]);
      expect(replica).toMatchObject({ account: 99, committed: true });
      expect(device.writes.lastIndexOf("removeStoredReplica")).toBeLessThan(
        device.writes.lastIndexOf("startWeb"),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "stays off on this device after its data is removed, until the researcher turns it on",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const account = fakeAccountZotero(connectedAs(KEY));
          const built = yield* setup({ device, replica, account });
          const source = yield* serviceOf(built);
          yield* source.removeData;
          yield* expectStatus(source, { kind: "off" });
          yield* expectNoAccess(source);
        }),
      );
      expect(replica.committed).toBe(false);

      const account = fakeAccountZotero(connectedAs(KEY));
      const built = yield* setup({ device, replica, account });
      const source = yield* serviceOf(built);
      yield* account.change(connectedAs(KEY));
      yield* built.idle;
      yield* expectStatus(source, { kind: "off" });
      expect(account.asked).toEqual([]);

      yield* source.turnOn;
      yield* built.idle;
      expect(replica).toMatchObject({ account: 42, committed: true });
    }).pipe(Effect.scoped),
);

it.effect(
  "reads the connection one time at each return from the account page until it is there, then syncs, and reads nothing at a later return",
  () =>
    Effect.gen(function* () {
      const account = fakeAccountZotero({ kind: "not-connected" });
      const replica = { account: undefined, locale: null, committed: false };
      const built = yield* setup({ device: deviceOf(), replica, account });
      const source = yield* serviceOf(built);
      yield* source.connectZotero;
      const before = account.asked.length;
      expect(account.asked.at(-1)).toBe("openAccountPage");
      const reads = () => account.asked.slice(before).length;
      const leave = Effect.andThen(built.setFocus(false), settle);
      const comeBack = Effect.andThen(built.setFocus(true), settle);

      for (const [visit, state] of [
        { kind: "not-connected" } as const,
        OFFLINE,
        connectedAs(KEY),
      ].entries()) {
        account.held.state = state;
        yield* leave;
        expect(reads()).toBe(visit);
        yield* comeBack;
        yield* until(Effect.sync(() => expect(reads()).toBe(visit + 1)));
      }
      yield* until(
        Effect.sync(() =>
          expect(replica).toMatchObject({ account: 42, committed: true }),
        ),
      );
      yield* built.idle;
      yield* expectStatus(source, { kind: "running", fromAccount: true });

      const synced = refreshes(built);
      yield* leave;
      yield* comeBack;
      yield* built.idle;
      expect([reads(), refreshes(built)]).toEqual([3, synced]);
    }).pipe(Effect.scoped),
);

it.effect(
  "reads the connection when the account page in the app closes, where the window keeps the focus, and one time when the focus also comes back",
  () =>
    Effect.gen(function* () {
      const account = fakeAccountZotero({ kind: "not-connected" });
      const replica = { account: undefined, locale: null, committed: false };
      const built = yield* setup({ device: deviceOf(), replica, account });
      const source = yield* serviceOf(built);
      yield* source.connectZotero;
      const before = account.asked.length;
      const reads = () => account.asked.length - before;
      yield* settle;

      yield* account.closePage;
      yield* until(Effect.sync(() => expect(reads()).toBe(1)));
      yield* built.idle;

      const answer = yield* Deferred.make<AccountZoteroState>();
      account.held.answer = Deferred.await(answer);
      yield* Effect.andThen(built.setFocus(false), settle);
      yield* Effect.andThen(built.setFocus(true), settle);
      yield* until(Effect.sync(() => expect(reads()).toBe(2)));
      yield* Effect.andThen(account.closePage, settle);
      account.held.answer = undefined;
      yield* Deferred.succeed(answer, { kind: "not-connected" });
      yield* built.idle;
      yield* settle;
      expect(reads()).toBe(2);

      account.held.state = connectedAs(KEY);
      yield* account.closePage;
      yield* until(
        Effect.sync(() =>
          expect(replica).toMatchObject({ account: 42, committed: true }),
        ),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "syncs at each return while the connected key cannot read the library, and not at a later return",
  () =>
    Effect.gen(function* () {
      const { device, replica } = yield* syncedDevice(KEY);
      const account = fakeAccountZotero(connectedAs(KEY));
      const built = yield* setup({ device, replica, account });
      const source = yield* serviceOf(built);
      built.behaviour.status = {
        ...SYNCED,
        problem: { _tag: "no-access", message: "" },
      };
      yield* Effect.exit(source.syncNow);
      yield* source.connectZotero;
      const before = refreshes(built);

      for (const [status, syncs] of [
        [built.behaviour.status, 1],
        [SYNCED, 2],
        [SYNCED, 2],
      ] as const) {
        yield* Effect.andThen(built.setFocus(false), settle);
        built.behaviour.status = status;
        yield* Effect.andThen(built.setFocus(true), settle);
        yield* until(
          Effect.sync(() => expect(refreshes(built) - before).toBe(syncs)),
        );
        yield* built.idle;
      }
      expect(refreshes(built) - before).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect("stops reading the connection at a return after the sign-out", () =>
  Effect.gen(function* () {
    const account = fakeAccountZotero({ kind: "not-connected" });
    const built = yield* setup({ device: deviceOf(), account });
    const source = yield* serviceOf(built);
    yield* source.connectZotero;
    yield* Effect.andThen(built.setFocus(false), settle);
    yield* account.change(SIGNED_OUT);
    yield* until(expectStatus(source, { kind: "no-key", signIn: true }));
    const before = account.asked.length;
    yield* Effect.andThen(built.setFocus(true), settle);
    yield* built.idle;
    yield* account.change({ kind: "not-connected" });
    yield* until(expectStatus(source, { kind: "no-account-key" }));
    const signedIn = account.asked.length;
    yield* Effect.andThen(built.setFocus(false), settle);
    yield* Effect.andThen(built.setFocus(true), settle);
    yield* built.idle;
    expect([signedIn - before, account.asked.length - signedIn]).toEqual([
      1, 0,
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "closes the library of a removed device key when the account has another Zotero user or does not answer",
  () =>
    Effect.gen(function* () {
      for (const [state, status] of [
        [connectedAs(OTHER_KEY), { kind: "other-user", accountUserID: 99 }],
        [OFFLINE, { kind: "no-account-key", state: OFFLINE }],
      ] as const) {
        const account = fakeAccountZotero(state);
        const built = yield* setup({
          source: "web-api",
          key: KEY,
          replica: replicaOf(),
          account,
        });
        const source = yield* serviceOf(built);
        yield* source.selectKeySecret(null);
        yield* expectStatus(source, status);
        expect(built.workers[0]!.stopped).toBe(true);
      }
    }).pipe(Effect.scoped),
);
