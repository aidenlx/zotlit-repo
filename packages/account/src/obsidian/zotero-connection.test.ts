import { assert, describe, it } from "@effect/vitest";
import { Clock, Context, DateTime, Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { inspect } from "node:util";
import { onTestFinished, vi } from "vitest";

import { completeSignIn, startCloud } from "@zotlit/cloud-testing";
import type { FakeZoteroConnection } from "@zotlit/cloud-testing/fake";
import { cloudConfig } from "@zotlit/device-grant/cloud.ts";
import type { AccountZoteroState } from "@zotlit/obsidian-kit/account-zotero.ts";
import {
  enableStartupLogging,
  logServices,
  releaseLogOutputs,
} from "@zotlit/plugin-kernel/effect-log.ts";

import {
  FAILED_READ_HOLD,
  makeAccountZotero,
  zoteroStateOf,
} from "./zotero-connection.ts";

import { transportOver } from "#__fixtures__/fetch-cloud.ts";
import { textIn } from "#__fixtures__/log-values.ts";
import {
  memoryPendingStore,
  memoryRevocationStore,
  memoryTokenStore,
  recordingBrowser,
} from "#__fixtures__/ports.ts";
import { Account, layerAccount } from "#core/account.ts";
import { AccountApiFailed } from "#core/api.ts";
import { AccountRefreshUnsettled, AccountRefused } from "#core/state.ts";

const PASSWORD = "a long test password";
const ADA = { email: "ada@example.edu", name: "Ada", password: PASSWORD };
const PRO = { planUntil: DateTime.makeUnsafe("2099-01-01T00:00:00Z") };
const KEY = "ZoteroKeyMarkerAAAAAAAAA";
const NEW_KEY = "ZoteroKeyMarkerBBBBBBBBB";
const ACCESS = {
  user: { library: true, files: true },
  groups: { all: { library: true } },
};
const CONNECTION: FakeZoteroConnection = {
  userId: 4242,
  userName: "ada.lovelace",
  key: KEY,
  access: ACCESS,
};
const CONNECTION_PATH = "/v1/zotero_connection";
const CHECK_PATH = "/v1/zotero_key_checks";

interface Refusal {
  readonly status: number;
  readonly code: string;
}

const connected = (key: string): AccountZoteroState => ({
  kind: "connected",
  userId: CONNECTION.userId,
  userName: CONNECTION.userName,
  access: ACCESS,
  key: Redacted.make(key),
});

const comparable = (state: AccountZoteroState) =>
  state.kind === "connected"
    ? { ...state, key: Redacted.value(state.key) }
    : state;

const vault = Effect.gen(function* () {
  const cloud = yield* Effect.acquireRelease(
    Effect.promise(() => startCloud()),
    (started) => Effect.promise(() => started.stop()),
  );
  const serverTime = yield* TestClock.withLive(Clock.currentTimeMillis);
  yield* TestClock.setTime(serverTime);
  const account = yield* Effect.promise(() =>
    cloud.createAccount({ ...ADA, ...PRO }),
  );
  const reaches = { api: true, refusal: undefined as Refusal | undefined };
  const requests: { readonly method: string; readonly path: string }[] = [];
  const send: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push({ method: init?.method ?? "GET", path: url.pathname });
    if (!reaches.api && url.pathname.startsWith("/v1/"))
      return Promise.reject(new TypeError("Failed to fetch"));
    if (reaches.refusal && url.pathname === CONNECTION_PATH) {
      const { status, code } = reaches.refusal;
      return Promise.resolve(
        Response.json(
          {
            type: `https://zotlit.com/problems/${code}`,
            status,
            title: code,
            detail: code,
            code,
          },
          { status, headers: { "content-type": "application/problem+json" } },
        ),
      );
    }
    return fetch(input, init);
  };
  const browser = recordingBrowser();
  const tokens = memoryTokenStore();
  const pending = memoryPendingStore();
  const revoking = memoryRevocationStore();
  const context = yield* Layer.build(
    layerAccount({
      vaultId: "vault-a",
      clientVersion: "2.3.0",
      config: Effect.sync(() =>
        cloudConfig("development", {
          accountOrigin: cloud.accountOrigin,
          apiOrigin: cloud.apiOrigin,
        }),
      ),
    }).pipe(
      Layer.provide([
        pending.layer,
        browser.layer,
        tokens.layer,
        revoking.layer,
        transportOver(send),
      ]),
    ),
  );
  const service = Context.get(context, Account);
  const zotero = yield* makeAccountZotero(service);
  const signIn = Effect.gen(function* () {
    yield* service.signIn;
    const callback = yield* Effect.promise(() =>
      completeSignIn(browser.opened.at(-1)!, {
        email: ADA.email,
        password: PASSWORD,
        consent: true,
      }),
    );
    const { code, state, iss } = Object.fromEntries(callback.searchParams);
    yield* service.receiveCallback({
      state,
      iss,
      code: code === undefined ? undefined : Redacted.make(code),
    });
  });
  const sent = (path: string) =>
    requests.filter((request) => request.path === path).length;
  return {
    cloud,
    accountId: account.id,
    reaches,
    requests,
    tokens,
    pending,
    revoking,
    service,
    zotero,
    signIn,
    reads: () => sent(CONNECTION_PATH),
    checks: () => sent(CHECK_PATH),
  };
});

describe("the Zotero connection of the signed-in account", () => {
  it.effect(
    "is connected with the Zotero user, the access and the key, from one request for many reads",
    () =>
      Effect.gen(function* () {
        const { cloud, accountId, zotero, signIn, reads } = yield* vault;
        cloud.setZotero(accountId, CONNECTION);
        yield* signIn;

        const first = yield* Effect.all(
          [zotero.current, zotero.current, zotero.current],
          { concurrency: "unbounded" },
        );
        const later = yield* zotero.current;

        assert.deepStrictEqual(
          [...first, later].map(comparable),
          Array.from({ length: 4 }, () => comparable(connected(KEY))),
        );
        assert.strictEqual(reads(), 1);
      }),
  );

  it.effect("is signed out with no request while no account is signed in", () =>
    Effect.gen(function* () {
      const { cloud, accountId, zotero, reads, checks } = yield* vault;
      cloud.setZotero(accountId, CONNECTION);

      const read = yield* zotero.current;
      const checked = yield* zotero.reportRefused(Redacted.make(KEY));

      assert.deepStrictEqual(
        [read, checked],
        [{ kind: "signed-out" }, { kind: "signed-out" }],
      );
      assert.deepStrictEqual([reads(), checks()], [0, 0]);
    }),
  );

  it.effect(
    "is not connected, or refused, as ZotLit Cloud answers, and holds that answer",
    () =>
      Effect.gen(function* () {
        const notConnected = yield* vault;
        yield* notConnected.signIn;
        const none = yield* notConnected.zotero.current;
        const noneAgain = yield* notConnected.zotero.current;

        const refused = yield* vault;
        refused.cloud.setZotero(refused.accountId, {
          ...CONNECTION,
          status: "refused",
        });
        yield* refused.signIn;
        const refusal = yield* refused.zotero.current;
        const refusalAgain = yield* refused.zotero.current;

        assert.deepStrictEqual(
          [none, noneAgain, refusal, refusalAgain],
          [
            { kind: "not-connected" },
            { kind: "not-connected" },
            { kind: "refused" },
            { kind: "refused" },
          ],
        );
        assert.deepStrictEqual([notConnected.reads(), refused.reads()], [1, 1]);
      }),
  );

  it.effect(
    "is unavailable while ZotLit Cloud cannot be reached, with one request for the reads at one time, and reads again later",
    () =>
      Effect.gen(function* () {
        const { cloud, accountId, zotero, signIn, reaches, reads } =
          yield* vault;
        cloud.setZotero(accountId, CONNECTION);
        yield* signIn;

        reaches.api = false;
        const [offline] = yield* Effect.all(
          [zotero.current, zotero.current, zotero.current],
          { concurrency: "unbounded" },
        );
        assert.strictEqual(reads(), 1);
        reaches.api = true;
        yield* TestClock.adjust(FAILED_READ_HOLD);
        const online = yield* zotero.current;

        assert.deepStrictEqual(
          [offline, comparable(online)],
          [
            { kind: "unavailable", reason: { kind: "offline" } },
            comparable(connected(KEY)),
          ],
        );
        assert.strictEqual(reads(), 2);
      }),
  );

  it.effect(
    "holds an answer that only a new version or a new sign-in can change",
    () =>
      Effect.gen(function* () {
        for (const [refusal, kind] of [
          [{ status: 426, code: "client_update_required" }, "update-required"],
          [{ status: 403, code: "insufficient_scope" }, "not-allowed"],
        ] as const) {
          const { zotero, signIn, reaches, reads } = yield* vault;
          yield* signIn;
          reaches.refusal = refusal;
          const first = yield* zotero.current;
          yield* TestClock.adjust("1 day");
          const later = yield* zotero.current;
          assert.deepStrictEqual(
            [first, later],
            [
              { kind: "unavailable", reason: { kind } },
              { kind: "unavailable", reason: { kind } },
            ],
          );
          assert.strictEqual(reads(), 1);
        }
      }),
  );

  it.effect(
    "reads again after a sign-out and a new sign-in, and when asked to after Zotero refused the key",
    () =>
      Effect.gen(function* () {
        const { cloud, accountId, service, zotero, signIn, reads } =
          yield* vault;
        cloud.setZotero(accountId, CONNECTION);
        yield* signIn;
        const before = yield* zotero.current;

        cloud.setZotero(accountId, { ...CONNECTION, key: NEW_KEY });
        const held = yield* zotero.current;
        const refreshed = yield* zotero.refresh;
        const readsBeforeSignOut = reads();

        yield* service.signOut;
        const signedOut = yield* zotero.current;
        const readsWhileSignedOut = reads() - readsBeforeSignOut;
        cloud.setZotero(accountId, CONNECTION);
        yield* signIn;
        const after = yield* zotero.current;
        yield* service.signOut;
        cloud.setZotero(accountId, { ...CONNECTION, key: NEW_KEY });
        yield* signIn;
        const switched = yield* zotero.current;

        const expected: AccountZoteroState[] = [
          connected(KEY),
          connected(KEY),
          connected(NEW_KEY),
          { kind: "signed-out" },
          connected(KEY),
          connected(NEW_KEY),
        ];
        assert.deepStrictEqual(
          [before, held, refreshed, signedOut, after, switched].map(comparable),
          expected.map(comparable),
        );
        assert.deepStrictEqual([readsWhileSignedOut, reads()], [0, 4]);
      }),
  );

  it.effect(
    "reads a refused key again the first time, reports it the second time, and becomes refused when Zotero refuses it there too",
    () =>
      Effect.gen(function* () {
        const { cloud, accountId, zotero, signIn, reads, checks } =
          yield* vault;
        cloud.setZotero(accountId, { ...CONNECTION, keyCheck: "refuses" });
        yield* signIn;
        yield* zotero.current;

        const again = yield* zotero.reportRefused(Redacted.make(KEY));
        assert.deepStrictEqual(comparable(again), comparable(connected(KEY)));
        assert.deepStrictEqual([checks(), reads()], [0, 2]);

        const reported = yield* zotero.reportRefused(Redacted.make(KEY));
        const later = yield* zotero.current;

        assert.deepStrictEqual(
          [reported, later],
          [{ kind: "refused" }, { kind: "refused" }],
        );
        assert.deepStrictEqual([checks(), reads()], [1, 2]);
      }),
  );

  it.effect(
    "gives the new key with no request to a caller that still has the old one, and renews one key one time",
    () =>
      Effect.gen(function* () {
        const { cloud, accountId, zotero, signIn, reads, checks } =
          yield* vault;
        cloud.setZotero(accountId, CONNECTION);
        yield* signIn;
        yield* zotero.current;
        cloud.setZotero(accountId, { ...CONNECTION, key: NEW_KEY });

        const both = yield* Effect.all(
          [
            zotero.renew(Redacted.make(KEY)),
            zotero.reportRefused(Redacted.make(KEY)),
          ],
          { concurrency: "unbounded" },
        );
        const kept = yield* zotero.renew(Redacted.make(NEW_KEY));

        assert.deepStrictEqual(
          [...both, kept].map(comparable),
          Array.from({ length: 3 }, () => comparable(connected(NEW_KEY))),
        );
        assert.deepStrictEqual([checks(), reads()], [0, 2]);
      }),
  );

  it.effect(
    "stays connected when ZotLit Cloud finds that Zotero accepts the key, and tells when Zotero did not answer or the connection is gone",
    () =>
      Effect.gen(function* () {
        const { cloud, accountId, zotero, signIn, reads, checks } =
          yield* vault;
        cloud.setZotero(accountId, { ...CONNECTION, keyCheck: "accepts" });
        yield* signIn;
        yield* zotero.current;
        const refused = zotero.reportRefused(Redacted.make(KEY));
        yield* refused;

        const accepted = yield* refused;
        cloud.setZotero(accountId, { ...CONNECTION, keyCheck: "silent" });
        const silent = yield* refused;
        const stillHeld = yield* zotero.current;
        cloud.setZotero(accountId, undefined);
        const gone = yield* refused;
        const afterGone = yield* zotero.current;

        assert.deepStrictEqual(
          [accepted, stillHeld].map(comparable),
          [connected(KEY), connected(KEY)].map(comparable),
        );
        assert.strictEqual(silent.kind, "unavailable");
        assert.strictEqual(
          silent.kind === "unavailable" ? silent.reason.kind : undefined,
          "zotero",
        );
        assert.deepStrictEqual(
          [gone, afterGone],
          [{ kind: "not-connected" }, { kind: "not-connected" }],
        );
        assert.deepStrictEqual([checks(), reads()], [3, 3]);
      }),
  );
});

describe("the key of the Zotero connection", () => {
  it.effect(
    "stays out of the stored records, the console of the plugin and the printed state",
    () => {
      const consoles = (
        ["log", "info", "debug", "warn", "error", "trace"] as const
      ).map((method) =>
        vi.spyOn(console, method).mockImplementation(() => undefined),
      );
      enableStartupLogging();
      onTestFinished(() => {
        releaseLogOutputs();
        for (const spy of consoles) spy.mockRestore();
      });
      return Effect.gen(function* () {
        const here = yield* vault;
        const { cloud, accountId, zotero, reaches } = here;
        cloud.setZotero(accountId, { ...CONNECTION, keyCheck: "silent" });
        yield* here.signIn;

        const state = yield* zotero.current;
        const refused = zotero.reportRefused(Redacted.make(KEY));
        yield* refused;
        const silent = yield* refused;
        cloud.setZotero(accountId, { ...CONNECTION, keyCheck: "refuses" });
        yield* refused;
        reaches.api = false;
        yield* zotero.refresh;
        reaches.api = true;
        cloud.setZotero(accountId, CONNECTION);
        const again = yield* zotero.refresh;
        yield* here.service.signOut;

        const written = consoles.flatMap((spy) => spy.mock.calls);
        const stored = [
          here.tokens.held.record,
          here.revoking.held.record,
          [...here.pending.routes.values()],
          [...here.pending.transactions.values()],
        ];
        assert.strictEqual(state.kind, "connected");
        assert.strictEqual(silent.kind, "unavailable");
        assert.include(textIn(written), "Could not read the Zotero connection");
        for (const text of [
          textIn(written),
          textIn(stored),
          JSON.stringify([state, again]),
          inspect([state, again], { depth: 10 }),
        ])
          assert.notInclude(text, KEY);
      }).pipe(Effect.provide(logServices));
    },
  );
});

describe("the state that an answer of ZotLit Cloud gives", () => {
  it("names the reason of each failure", () => {
    const refusal = (kind: "limit" | "unavailable", code: string) =>
      AccountRefused.make({ refusal: { kind, code, retryAt: 60_000 } });
    assert.deepStrictEqual(
      [
        zoteroStateOf(refusal("unavailable", "zotero_unavailable")),
        zoteroStateOf(refusal("limit", "rate_limited")),
        zoteroStateOf(AccountApiFailed.make({ category: "transport" })),
        zoteroStateOf(AccountRefreshUnsettled.make({ reason: "transport" })),
        zoteroStateOf(
          AccountApiFailed.make({
            category: "status",
            status: 426,
            code: "client_update_required",
          }),
        ),
        zoteroStateOf(
          AccountApiFailed.make({ category: "status", status: 500 }),
        ),
      ],
      [
        { kind: "unavailable", reason: { kind: "zotero", retryAt: 60_000 } },
        { kind: "unavailable", reason: { kind: "cloud", retryAt: 60_000 } },
        { kind: "unavailable", reason: { kind: "offline" } },
        { kind: "unavailable", reason: { kind: "offline" } },
        { kind: "unavailable", reason: { kind: "update-required" } },
        { kind: "unavailable", reason: { kind: "cloud", retryAt: undefined } },
      ],
    );
  });
});
