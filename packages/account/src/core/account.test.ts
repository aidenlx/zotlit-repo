import { assert, describe, it } from "@effect/vitest";
import {
  Clock,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Scope,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import { request } from "node:http";

import {
  ACCESS_TOKEN_SECONDS,
  FILE_ADDRESS_SECONDS,
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
  OAUTH_REDIRECT_URI,
} from "@zotlit/cloud-contract";
import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import type { Cloud, StandInAccount } from "@zotlit/cloud-testing";
import { answerCode, completeSignIn, startCloud } from "@zotlit/cloud-testing";
import {
  bodyCases,
  bodyAnswer,
  rangeAnswers,
} from "@zotlit/plugin-kernel/__fixtures__/range-answers.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { memoryStoreFolder } from "@zotlit/plugin-services/__fixtures__/memory-store-folder.ts";
import { fillFile } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import {
  directPreview,
  storeBackedSource,
  watchFile,
} from "@zotlit/plugin-services/core/attachment-file/stored-source.ts";
import { makeFileStore } from "@zotlit/plugin-services/worker/attachment-file/file-store.ts";
import type { SourceReadFailed } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { BytesHeld } from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { presenceOf } from "@zotlit/plugin-services/worker/attachment-file/store.ts";

import { Account, layerAccount } from "./account.ts";
import { authCallbackAction, signedOutAction } from "./callback-action.ts";
import { cloudConfig } from "./cloud.ts";
import {
  cloudSource,
  layerFileHttpClient,
  openCloudFile,
} from "./file-source.ts";
import { accountRows } from "./page-model.ts";
import {
  AccountRead,
  AccountState,
  CallbackOutcome,
  Warning,
} from "./state.ts";

import { transportOver } from "#__fixtures__/fetch-cloud.ts";
import { FETCH_FAILURES } from "#__fixtures__/fetch-failures.ts";
import {
  memoryPendingStore,
  memoryRevocationStore,
  memoryTokenStore,
  recordingBrowser,
} from "#__fixtures__/ports.ts";

const PASSWORD = "a long test password";
const ADA = { email: "ada@example.edu", name: "Ada", password: PASSWORD };
const PRO = {
  planUntil: DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
} as const;
const readOf = (
  account: StandInAccount,
  planUntil: DateTime.Utc,
): CloudAccount => ({
  object: "account",
  ...account,
  id: AccountId.make(account.id),
  plan_ends_at: DateTime.toDateUtc(planUntil),
  storage: { used_bytes: 0, quota_bytes: 25_000_000_000 },
});
const LATER = DateTime.makeUnsafe("2099-02-01T00:00:00Z");
const VAULT = "vault-a";
const DISCOVERY = "/api/auth/.well-known/openid-configuration";

const refreshTokenOf = (record: string) =>
  (JSON.parse(record) as { readonly refreshToken: string }).refreshToken;

const serverTimeMillis = TestClock.withLive(Clock.currentTimeMillis);

/** The stand-in stamps its tokens with the real time, so the clock of the vault starts there. */
const atServerTime = Effect.flatMap(
  TestClock.withLive(Clock.currentTimeMillis),
  (now) => TestClock.setTime(now),
);

const standIn = (options?: Parameters<typeof startCloud>[0]) =>
  Effect.acquireRelease(
    Effect.promise(() => startCloud(options)),
    (cloud) => Effect.promise(() => cloud.stop()),
  ).pipe(Effect.tap(atServerTime));

const cloudStandIn = standIn();

const quickCodeCloud = standIn({ codeIntervalSeconds: 1 });

async function refreshAnswer(cloud: Cloud, refreshToken: string) {
  const response = await fetch(`${cloud.accountOrigin}/api/auth/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      resource: `${cloud.apiOrigin}/`,
    }),
  });
  return {
    status: response.status,
    body: (await response.json()) as { error?: string },
  };
}

interface Navigation {
  readonly status: number;
  readonly location: string | undefined;
  readonly cookie: string;
}

const navigate = (url: string, confirmWith?: { readonly cookie: string }) =>
  Effect.promise(
    () =>
      new Promise<Navigation>((resolve, reject) => {
        const sent = request(
          url,
          {
            method: confirmWith ? "POST" : "GET",
            headers: {
              accept: "text/html",
              "sec-fetch-mode": "navigate",
              ...(confirmWith && {
                cookie: confirmWith.cookie,
                "content-type": "application/x-www-form-urlencoded",
              }),
            },
          },
          (answer) => {
            answer.resume();
            resolve({
              status: answer.statusCode ?? 0,
              location: answer.headers.location,
              cookie: (answer.headers["set-cookie"] ?? [])
                .map((line) => line.split(";")[0])
                .join("; "),
            });
          },
        );
        sent.on("error", reject);
        sent.end(confirmWith ? "action=confirm" : undefined);
      }),
  );

const sentEndSession = (ended: readonly string[]) => {
  assert.lengthOf(ended, 1);
  const url = new URL(ended[0]!);
  return { url: url.href, state: url.searchParams.get("state") };
};

const returnsToObsidian = (
  { status, location }: Navigation,
  state: string | null,
) =>
  assert.deepStrictEqual(
    { status, location },
    {
      status: 302,
      location: `${OAUTH_POST_LOGOUT_REDIRECT_URI}?state=${state}`,
    },
  );

const vaultOver = Effect.fnUntraced(function* (
  cloud: Cloud,
  store: ReturnType<typeof memoryTokenStore> = memoryTokenStore(),
  {
    losesTokenAnswers = 0,
    lostAs = new TypeError("Failed to fetch"),
    accountReaches = { now: true, failure: new TypeError("Failed to fetch") },
    revokesReach = { now: true },
    apiReaches = { now: true },
    pending = memoryPendingStore(),
    revoking = memoryRevocationStore(),
  }: {
    readonly losesTokenAnswers?: number;
    readonly lostAs?: Error;
    readonly accountReaches?: { now: boolean; readonly failure: Error };
    readonly revokesReach?: { now: boolean };
    readonly apiReaches?: { now: boolean };
    readonly pending?: ReturnType<typeof memoryPendingStore>;
    readonly revoking?: ReturnType<typeof memoryRevocationStore>;
  } = {},
) {
  const requests: {
    readonly url: string;
    readonly path: string;
    readonly record: Option.Option<string>;
  }[] = [];
  let toLose = losesTokenAnswers;
  const send: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname;
    requests.push({ url: url.href, path, record: store.held.record });
    if (!accountReaches.now && url.origin === cloud.accountOrigin)
      return Promise.reject(accountReaches.failure);
    if (!revokesReach.now && path.endsWith("/oauth2/revoke"))
      return Promise.reject(new TypeError("Failed to fetch"));
    if (!apiReaches.now && path.startsWith("/v1/"))
      return Promise.reject(new TypeError("Failed to fetch"));
    const answer = fetch(input, init);
    if (toLose === 0 || !path.endsWith("/oauth2/token")) return answer;
    toLose -= 1;
    return answer.then(() => Promise.reject(lostAs));
  };
  const browser = recordingBrowser();
  const context = yield* Layer.build(
    layerAccount({
      vaultId: VAULT,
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
        store.layer,
        revoking.layer,
        transportOver(send),
      ]),
    ),
  );
  const service = Context.get(context, Account);
  const answer = (consent = true) =>
    Effect.promise(async () => {
      const callback = await completeSignIn(browser.opened.at(-1)!, {
        email: ADA.email,
        password: PASSWORD,
        consent,
      });
      const { code, state, error, iss } = Object.fromEntries(
        callback.searchParams,
      );
      return {
        state,
        error,
        iss,
        code: code === undefined ? undefined : Redacted.make(code),
      };
    });
  const tokenRequests = () =>
    requests.filter(({ path }) => path.endsWith("/oauth2/token")).length;
  const signedIn = Effect.gen(function* () {
    yield* service.signIn;
    const params = yield* answer();
    yield* service.receiveCallback(params);
  });
  const settled = service.changes.pipe(
    Stream.filter(
      (state) =>
        !(state._tag === "SignedIn" && state.account._tag === "Loading"),
    ),
    Stream.runHead,
    Effect.map((state) => Option.getOrThrow(state)),
  );
  return {
    pending,
    browser,
    store,
    requests,
    service,
    answer,
    tokenRequests,
    signedIn,
    settled,
  };
});

const signedInVault = Effect.gen(function* () {
  const cloud = yield* cloudStandIn;
  const account = yield* Effect.promise(() =>
    cloud.createAccount({ ...ADA, ...PRO }),
  );
  const vault = yield* vaultOver(cloud);
  return { cloud, account, ...vault };
});

describe("the account core against the cloud stand-in", () => {
  it("names the action of the redirect URI that the cloud accepts", () => {
    assert.strictEqual(`obsidian://${authCallbackAction}`, OAUTH_REDIRECT_URI);
  });

  it("names the action of the sign-out return address that the cloud accepts", () => {
    assert.strictEqual(
      `obsidian://${signedOutAction}`,
      OAUTH_POST_LOGOUT_REDIRECT_URI,
    );
  });

  it.effect("signs in through the browser and shows the account and plan", () =>
    Effect.gen(function* () {
      const { account, browser, service, answer, tokenRequests, pending } =
        yield* signedInVault;

      yield* service.signIn;
      const waiting = yield* service.state;
      assert.strictEqual(waiting._tag, "SigningIn");
      assert.lengthOf(browser.opened, 1);

      const outcome = yield* Effect.flatMap(answer(), (params) =>
        service.receiveCallback(params),
      );

      assert.deepStrictEqual(outcome, CallbackOutcome.SignedIn());
      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedIn({
          account: AccountRead.Read({
            me: readOf(account, PRO.planUntil),
            warning: Warning.None(),
          }),
        }),
      );
      assert.strictEqual(tokenRequests(), 1);
      assert.strictEqual(pending.routes.size, 0);
      assert.strictEqual(pending.transactions.size, 0);
    }),
  );

  it.effect(
    "opens the account page of the account origin of the session, and does not close it at the unload",
    () =>
      Effect.gen(function* () {
        const { cloud, browser, before } = yield* Effect.scoped(
          Effect.gen(function* () {
            const vault = yield* signedInVault;
            yield* vault.service.openCloudPage("account");
            assert.deepStrictEqual(vault.browser.opened, []);

            yield* vault.signedIn;
            const before = vault.browser.calls.length;
            yield* vault.service.openCloudPage("account");
            return { ...vault, before };
          }),
        );

        assert.deepStrictEqual(browser.opened.slice(-1), [
          `${cloud.accountOrigin}/account`,
        ]);
        assert.deepStrictEqual(browser.calls.slice(before), ["open"]);
      }),
  );

  it.effect("shows a changed plan after a new read", () =>
    Effect.gen(function* () {
      const { cloud, account, service, answer } = yield* signedInVault;
      yield* service.signIn;
      yield* Effect.flatMap(answer(), (params) =>
        service.receiveCallback(params),
      );

      cloud.setPlan(account.id, { planUntil: LATER });
      yield* service.reload;

      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedIn({
          account: AccountRead.Read({
            me: readOf(account, LATER),
            warning: Warning.None(),
          }),
        }),
      );
    }),
  );

  it.effect(
    "signs both vaults out by the server with the neutral text when the cloud ends the sign-ins of the account",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() =>
          cloud.createAccount({ ...ADA, ...PRO }),
        );
        const first = yield* vaultOver(cloud);
        const second = yield* vaultOver(cloud);
        yield* first.signedIn;
        yield* second.signedIn;

        yield* Effect.promise(() => cloud.endSignIns(account.id));
        yield* first.service.reload;
        yield* second.service.reload;

        for (const vault of [first, second]) {
          const state = yield* vault.service.state;
          assert.deepStrictEqual(
            state,
            AccountState.SignedOut({
              notice: "endedByServer",
              revocationPending: false,
            }),
          );
          assert.deepStrictEqual(vault.store.held.record, Option.none());
          assert.deepStrictEqual(
            vault.requests.slice(-3).map(({ path }) => path),
            ["/v1/account", DISCOVERY, "/api/auth/oauth2/token"],
          );
        }
      }),
  );

  it.effect(
    "keeps the session when the cloud answers 503 and shows the time of its Retry-After",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* signedInVault;
        yield* signedIn;
        const kept = store.held.record;
        cloud.refuseNext("account", { status: 503 });
        const now = yield* Clock.currentTimeMillis;

        yield* service.reload;

        const state = yield* service.state;
        assert.strictEqual(
          state._tag === "SignedIn" &&
            state.account._tag !== "Loading" &&
            state.account.warning._tag,
          "Unavailable",
        );
        const retryAt =
          state._tag === "SignedIn" &&
          state.account._tag !== "Loading" &&
          state.account.warning._tag === "Unavailable"
            ? state.account.warning.retryAt
            : 0;
        assert.isAtLeast(retryAt, now + 30_000);
        assert.isAtMost(retryAt, now + 35_000);
        assert.deepStrictEqual(store.held.record, kept);
      }),
  );

  it.effect(
    "keeps the session after one stray 401 with one forced refresh and one more read",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn, tokenRequests } =
          yield* signedInVault;
        yield* signedIn;
        const kept = store.held.record;
        cloud.refuseNext("account", { status: 401 });

        yield* service.reload;

        const state = yield* service.state;
        assert.strictEqual(
          state._tag === "SignedIn" && state.account._tag,
          "Read",
        );
        assert.strictEqual(tokenRequests(), 2);
        assert.notDeepEqual(store.held.record, kept);
      }),
  );

  it.effect(
    "ends the sign-in as failed when the researcher denies consent",
    () =>
      Effect.gen(function* () {
        const { service, answer, tokenRequests, pending } =
          yield* signedInVault;
        yield* service.signIn;

        const params = yield* answer(false);
        const outcome = yield* service.receiveCallback(params);

        assert.strictEqual(params.error, "access_denied");
        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "refused" }),
        );
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.strictEqual(tokenRequests(), 0);
        assert.strictEqual(pending.routes.size, 0);
        assert.strictEqual(pending.transactions.size, 0);
      }),
  );

  it.effect(
    "keeps waiting, with no token request, when a callback names a state it does not know",
    () =>
      Effect.gen(function* () {
        const { service, answer, tokenRequests } = yield* signedInVault;
        yield* service.signIn;
        const params = yield* answer();

        const outcome = yield* service.receiveCallback({
          ...params,
          state: "another-state",
        });

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SigningIn");
        assert.strictEqual(tokenRequests(), 0);
        const genuine = yield* service.receiveCallback(params);
        assert.deepStrictEqual(genuine, CallbackOutcome.SignedIn());
      }),
  );

  it.effect(
    "keeps the account, sends no second token request and names the link as used when a callback comes again",
    () =>
      Effect.gen(function* () {
        const { service, answer, tokenRequests } = yield* signedInVault;
        yield* service.signIn;
        const params = yield* answer();
        yield* service.receiveCallback(params);
        const signedIn = yield* service.state;

        const outcome = yield* service.receiveCallback(params);

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "used" }),
        );
        const kept = yield* service.state;
        assert.deepStrictEqual(kept, signedIn);
        assert.strictEqual(tokenRequests(), 1);
      }),
  );

  it.effect(
    "leaves the record of a sign-in that another vault started, and its own wait, as they are",
    () =>
      Effect.gen(function* () {
        const { cloud, service, pending, tokenRequests } = yield* signedInVault;
        yield* service.signIn;
        const now = yield* Clock.currentTimeMillis;
        const issuer = `${cloud.accountOrigin}/api/auth`;
        const route = {
          state: "state-of-vault-b",
          vaultId: "vault-b",
          expires: now + 60_000,
        };
        pending.routes.set(route.state, route);

        const outcome = yield* service.receiveCallback({
          state: route.state,
          code: Redacted.make("a-code"),
          iss: issuer,
        });

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "other-vault" }),
        );
        assert.deepStrictEqual(pending.routes.get(route.state), route);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SigningIn");
        assert.strictEqual(tokenRequests(), 0);
      }),
  );

  it.effect(
    "refuses a callback from another issuer or with no issuer before it uses the state",
    () =>
      Effect.gen(function* () {
        const { service, answer, pending, tokenRequests } =
          yield* signedInVault;
        yield* service.signIn;
        const { iss, ...params } = yield* answer();

        const other = yield* service.receiveCallback({
          ...params,
          iss: "https://another-issuer.test/api/auth",
        });
        const absent = yield* service.receiveCallback(params);

        assert.deepStrictEqual(
          [other, absent].map((outcome) =>
            outcome._tag === "Failed" ? outcome.reason : outcome._tag,
          ),
          ["issuer", "issuer"],
        );
        assert.strictEqual(tokenRequests(), 0);
        assert.strictEqual(pending.routes.size, 1);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SigningIn");
        const genuine = yield* service.receiveCallback({ ...params, iss });
        assert.strictEqual(genuine._tag, "SignedIn");
      }),
  );

  it.effect(
    "refuses a callback that arrives after the sign-in expired, and names it as expired when it comes again",
    () =>
      Effect.gen(function* () {
        const { service, answer, pending, tokenRequests } =
          yield* signedInVault;
        yield* service.signIn;
        const params = yield* answer();

        yield* TestClock.adjust(Duration.minutes(11));
        const outcome = yield* service.receiveCallback(params);
        const again = yield* service.receiveCallback(params);

        assert.deepStrictEqual(
          [outcome, again],
          [
            CallbackOutcome.Failed({ reason: "expired" }),
            CallbackOutcome.Failed({ reason: "expired" }),
          ],
        );
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.strictEqual(pending.routes.size, 0);
        assert.strictEqual(tokenRequests(), 0);
      }),
  );

  it.effect(
    "returns to the signed-out state when the sign-in is cancelled, and names the cancelled sign-in at its late callback",
    () =>
      Effect.gen(function* () {
        const { service, answer, pending } = yield* signedInVault;
        yield* service.signIn;
        const params = yield* answer();

        yield* service.cancelSignIn;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "cancelled",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(
          [...pending.routes.values()].map(({ withdrawn }) => withdrawn),
          [true],
        );
        assert.strictEqual(pending.transactions.size, 0);
        const late = yield* service.receiveCallback(params);
        assert.deepStrictEqual(late, CallbackOutcome.Withdrawn());
        assert.strictEqual(pending.routes.size, 0);
        assert.notDeepEqual(
          late,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        const after = yield* service.state;
        assert.deepStrictEqual(after, state);
      }),
  );

  it.effect(
    "gets a new access token for a call after the first one expired",
    () =>
      Effect.gen(function* () {
        const { account, service, answer, tokenRequests } =
          yield* signedInVault;
        yield* service.signIn;
        yield* Effect.flatMap(answer(), (params) =>
          service.receiveCallback(params),
        );

        yield* TestClock.adjust(Duration.seconds(ACCESS_TOKEN_SECONDS + 60));
        const me = yield* service.api.me;

        assert.deepStrictEqual(me, readOf(account, PRO.planUntil));
        assert.strictEqual(tokenRequests(), 2);
      }),
  );

  it.effect(
    "opens the end-session page of the cloud with the ID token of the sign-in at a sign-out; the cloud returns to Obsidian with no page, also for a browser session that already ended, and the return of that sign-out closes the in-app browser once",
    () =>
      Effect.gen(function* () {
        const { browser, service, signedIn } = yield* signedInVault;
        yield* signedIn;

        yield* service.signOut;
        yield* service.signOut;
        const sent = sentEndSession(browser.ended);
        const first = yield* navigate(sent.url);
        const again = yield* navigate(sent.url);
        yield* service.receiveSignedOut("another-state");
        yield* service.receiveSignedOut(undefined);
        const before = [...browser.calls];
        yield* service.receiveSignedOut(sent.state ?? undefined);
        yield* service.receiveSignedOut(sent.state ?? undefined);

        returnsToObsidian(first, sent.state);
        returnsToObsidian(again, sent.state);
        assert.deepStrictEqual(before, ["open", "close"]);
        assert.deepStrictEqual(browser.calls, ["open", "close", "close"]);
        assert.deepStrictEqual(browser.closes, [
          "returned-by-link",
          "returned-by-link",
        ]);
      }),
  );

  it.effect(
    "keeps the ID token across a refresh, and the cloud returns to Obsidian at the sign-out",
    () =>
      Effect.gen(function* () {
        const { browser, service, answer, tokenRequests } =
          yield* signedInVault;
        yield* service.signIn;
        yield* Effect.flatMap(answer(), (params) =>
          service.receiveCallback(params),
        );
        yield* TestClock.adjust(Duration.seconds(ACCESS_TOKEN_SECONDS + 60));
        yield* service.api.me;

        yield* service.signOut;
        const sent = sentEndSession(browser.ended);
        const returned = yield* navigate(sent.url);

        assert.strictEqual(tokenRequests(), 2);
        returnsToObsidian(returned, sent.state);
      }),
  );
});

describe("a vault with a stored session, against the cloud stand-in", () => {
  it.effect(
    "stays signed in after a restart, and saves the new refresh token before it uses the new access token",
    () =>
      Effect.gen(function* () {
        const { cloud, account, store, signedIn } = yield* signedInVault;
        yield* signedIn;
        const first = store.held.record;

        const restarted = yield* vaultOver(cloud, store);
        const atStart = yield* restarted.service.state;
        const state = yield* restarted.settled;

        assert.deepStrictEqual(
          atStart,
          AccountState.SignedIn({
            account: AccountRead.Loading({ last: Option.none() }),
          }),
        );
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: readOf(account, PRO.planUntil),
              warning: Warning.None(),
            }),
          }),
        );
        const second = store.held.record;
        assert.isTrue(Option.isSome(first) && Option.isSome(second));
        assert.notDeepEqual(second, first);
        assert.deepStrictEqual(
          restarted.requests.map(({ path, record }) => ({ path, record })),
          [
            { path: DISCOVERY, record: first },
            { path: "/api/auth/oauth2/token", record: first },
            { path: "/v1/account", record: second },
          ],
        );
        const again = yield* vaultOver(cloud, store);
        const later = yield* again.settled;
        assert.deepStrictEqual(later, state);
      }),
  );

  it.effect(
    "signs out with the reason to sign in again, and removes the record, when a restart finds a refresh token that the cloud already replaced",
    () =>
      Effect.gen(function* () {
        const { cloud, store, signedIn } = yield* signedInVault;
        yield* signedIn;
        const unsaved = Option.getOrThrow(store.held.record);
        const refreshed = yield* vaultOver(cloud, store);
        yield* refreshed.settled;
        yield* Effect.promise(() => cloud.endRefreshReuse());

        const stale = memoryTokenStore(unsaved);
        const restarted = yield* vaultOver(cloud, stale);
        const state = yield* restarted.settled;

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(stale.held.record, Option.none());
        assert.deepStrictEqual(
          restarted.requests.map(({ path }) => path),
          [DISCOVERY, "/api/auth/oauth2/token"],
        );
      }),
  );

  it.effect(
    "signs out: the cloud refuses the refresh token after it, and the record and the session are gone",
    () =>
      Effect.gen(function* () {
        const { cloud, store, service, requests, signedIn } =
          yield* signedInVault;
        yield* signedIn;
        const { refreshToken } = JSON.parse(
          Option.getOrThrow(store.held.record),
        ) as { refreshToken: string };

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.strictEqual(requests.at(-1)?.path, "/api/auth/oauth2/revoke");
        const refused = yield* Effect.promise(() =>
          refreshAnswer(cloud, refreshToken),
        );
        assert.strictEqual(refused.status, 400);
        assert.strictEqual(refused.body.error, "invalid_grant");
        const error = yield* Effect.flip(service.api.me);
        assert.strictEqual(error._tag, "AccountSignedOut");
        const restarted = yield* vaultOver(cloud, store);
        const after = yield* restarted.service.state;
        assert.deepStrictEqual(
          after,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.lengthOf(restarted.requests, 0);
      }),
  );

  it.effect(
    "leaves another vault of the same account signed in after the sign-out of one vault",
    () =>
      Effect.gen(function* () {
        const here = yield* signedInVault;
        const there = yield* vaultOver(here.cloud);
        yield* here.signedIn;
        yield* there.signedIn;

        yield* here.service.signOut;

        const restarted = yield* vaultOver(here.cloud, there.store);
        const state = yield* restarted.settled;
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: readOf(here.account, PRO.planUntil),
              warning: Warning.None(),
            }),
          }),
        );
      }),
  );

  it.effect.each(FETCH_FAILURES)(
    "keeps the session past 5 s with no unsettled mark and sends no refresh token at a start while each request to the account host fails as on %s, and refreshes at the next read after the host answers again",
    ([, failure]) =>
      Effect.gen(function* () {
        const { cloud, account, store, signedIn } = yield* signedInVault;
        yield* signedIn;
        const first = store.held.record;
        const accountReaches = { now: false, failure };

        const restarted = yield* vaultOver(cloud, store, { accountReaches });
        const unread = yield* restarted.settled;
        yield* TestClock.adjust(Duration.seconds(6));
        const later = yield* restarted.service.state;
        const kept = store.held.record;
        const tokensWhileUnanswered = restarted.tokenRequests();
        accountReaches.now = true;
        yield* restarted.service.reload;
        const read = yield* restarted.service.state;

        assert.deepStrictEqual(
          unread,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(later, unread);
        assert.deepStrictEqual(kept, first);
        assert.strictEqual(tokensWhileUnanswered, 0);
        assert.deepStrictEqual(
          read,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: readOf(account, PRO.planUntil),
              warning: Warning.None(),
            }),
          }),
        );
        assert.strictEqual(restarted.tokenRequests(), 1);
        assert.notDeepEqual(store.held.record, first);
      }),
  );

  it.effect.each(FETCH_FAILURES)(
    "sets the unsettled mark in the record when the answer of a refresh is lost as on %s",
    ([, failure]) =>
      Effect.gen(function* () {
        const { cloud, store, signedIn } = yield* signedInVault;
        yield* signedIn;
        const first = store.held.record;

        const lossy = yield* vaultOver(cloud, store, {
          losesTokenAnswers: 1,
          lostAs: failure,
        });
        const unread = yield* lossy.settled;
        const marked = store.held.record;

        assert.deepStrictEqual(
          unread,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(
          Option.map(marked, (record) => refreshTokenOf(record)),
          Option.map(first, (record) => refreshTokenOf(record)),
        );
        assert.notDeepEqual(marked, first);
        assert.include(
          Option.getOrThrow(marked),
          '"unsettled":{"firstSentAt":',
        );
      }),
  );

  it.effect(
    "Tokens-neg-noWindow: stays signed in when the answer of a refresh is lost and the same refresh token goes again 4 s later, inside the reuse window of the cloud, and another vault stays signed in",
    () =>
      Effect.gen(function* () {
        const here = yield* signedInVault;
        const there = yield* vaultOver(here.cloud);
        yield* here.signedIn;
        yield* there.signedIn;
        const first = here.store.held.record;
        const restarted = yield* vaultOver(here.cloud, here.store, {
          losesTokenAnswers: 1,
        });
        const unread = yield* restarted.settled;
        const marked = here.store.held.record;

        yield* TestClock.adjust(Duration.seconds(4));
        yield* restarted.service.reload;
        yield* TestClock.adjust(Duration.seconds(5));
        yield* Effect.promise(() => here.cloud.endRefreshReuse());

        assert.deepStrictEqual(
          unread,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(
          Option.map(marked, (record) => refreshTokenOf(record)),
          Option.map(first, (record) => refreshTokenOf(record)),
        );
        assert.notDeepEqual(marked, first);
        const read = yield* restarted.service.state;
        assert.deepStrictEqual(
          read,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: readOf(here.account, PRO.planUntil),
              warning: Warning.None(),
            }),
          }),
        );
        const second = here.store.held.record;
        assert.isTrue(Option.isSome(second));
        assert.notDeepEqual(second, first);
        assert.deepStrictEqual(
          restarted.requests.map(({ path, record }) => ({ path, record })),
          [
            { path: DISCOVERY, record: first },
            { path: "/api/auth/oauth2/token", record: first },
            { path: DISCOVERY, record: marked },
            { path: "/api/auth/oauth2/token", record: marked },
            { path: "/v1/account", record: second },
          ],
        );
        const other = yield* vaultOver(here.cloud, there.store);
        const state = yield* other.settled;
        assert.strictEqual(
          state._tag === "SignedIn" && state.account._tag,
          "Read",
        );
      }),
  );

  it.effect(
    "leaves another vault of the same account able to refresh after the sign-out of a vault that lost a refresh answer",
    () =>
      Effect.gen(function* () {
        const here = yield* signedInVault;
        const there = yield* vaultOver(here.cloud);
        yield* here.signedIn;
        yield* there.signedIn;
        const lossy = yield* vaultOver(here.cloud, here.store, {
          losesTokenAnswers: 1,
        });
        const unread = yield* lossy.settled;

        yield* lossy.service.signOut;

        assert.deepStrictEqual(
          unread,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(
          lossy.requests.map(({ path }) => path),
          [DISCOVERY, "/api/auth/oauth2/token"],
        );
        assert.deepStrictEqual(here.store.held.record, Option.none());
        const restarted = yield* vaultOver(here.cloud, there.store);
        const state = yield* restarted.settled;
        assert.strictEqual(
          state._tag === "SignedIn" && state.account._tag,
          "Read",
        );
      }),
  );
});

describe("a refresh whose answer is lost, against the cloud stand-in", () => {
  const RETURNS = [
    { when: "30 s later", wait: Duration.seconds(30), restart: false },
    { when: "10 minutes later", wait: Duration.minutes(10), restart: false },
    {
      when: "at a restart of Obsidian an hour later",
      wait: Duration.hours(1),
      restart: true,
    },
  ] as const;
  const READ_ROW = (account: StandInAccount) =>
    AccountState.SignedIn({
      account: AccountRead.Read({
        me: readOf(account, PRO.planUntil),
        warning: Warning.None(),
      }),
    });
  const NO_CONNECTION = AccountState.SignedIn({
    account: AccountRead.Unread({ warning: Warning.Connection() }),
  });

  const lostThenBack = Effect.fnUntraced(function* (
    step: "request" | "answer",
    { wait, restart }: (typeof RETURNS)[number],
  ) {
    const here = yield* signedInVault;
    const there = yield* vaultOver(here.cloud);
    yield* here.signedIn;
    yield* there.signedIn;
    const first = here.store.held.record;
    const running = yield* Scope.make();
    here.cloud.closeAccountHostAt(step);
    const lossy = yield* vaultOver(here.cloud, here.store).pipe(
      Scope.provide(running),
    );
    const unread = yield* lossy.settled;
    const marked = here.store.held.record;

    yield* TestClock.adjust(Duration.seconds(6));
    yield* lossy.service.reload;
    const offline = yield* lossy.service.state;
    const sentOffline = lossy.tokenRequests();
    yield* TestClock.adjust(wait);
    yield* Effect.promise(() => here.cloud.endRefreshReuse());
    yield* Effect.promise(() => here.cloud.openAccountHost());

    let back = lossy;
    if (restart) {
      yield* Scope.close(running, Exit.void);
      back = yield* vaultOver(here.cloud, here.store);
      yield* back.settled;
    } else yield* lossy.service.reload;
    const state = yield* back.service.state;
    const resent = back.requests.filter(({ path }) =>
      path.endsWith("/oauth2/token"),
    );
    const sentBack = back.tokenRequests();
    yield* back.service.reload;
    const sentLater = back.tokenRequests();
    const other = yield* vaultOver(here.cloud, there.store);
    const otherState = yield* other.settled;

    assert.deepStrictEqual(unread, NO_CONNECTION);
    assert.deepStrictEqual(
      Option.map(marked, (record) => refreshTokenOf(record)),
      Option.map(first, (record) => refreshTokenOf(record)),
    );
    assert.include(Option.getOrThrow(marked), '"unsettled":{"firstSentAt":');
    assert.deepStrictEqual(offline, NO_CONNECTION);
    assert.strictEqual(sentOffline, 1);
    assert.deepStrictEqual(resent.at(-1)?.record, marked);
    assert.deepStrictEqual(otherState, READ_ROW(here.account));
    return { here, back, state, sentBack, sentLater };
  });

  it.effect.each(RETURNS)(
    "keeps the sign-in when a refresh that never reached the cloud gets no answer, and carries on with the same refresh token when the account host answers again $when",
    (back) =>
      Effect.gen(function* () {
        const { here, state, sentBack, sentLater } = yield* lostThenBack(
          "request",
          back,
        );

        assert.deepStrictEqual(state, READ_ROW(here.account));
        const record = Option.getOrThrow(here.store.held.record);
        assert.notInclude(record, "unsettled");
        assert.strictEqual(sentLater, sentBack);
      }),
  );

  it.effect.each(RETURNS)(
    "ends only the sign-in of this vault, with the text that ZotLit signed it out, when a refresh reached the cloud, its answer is lost and the same refresh token goes again $when, and sends that refresh token never again; another vault of the account stays signed in and refreshes",
    (back) =>
      Effect.gen(function* () {
        const {
          here,
          back: vault,
          state,
          sentBack,
          sentLater,
        } = yield* lostThenBack("answer", back);
        const error = yield* Effect.flip(vault.service.api.me);

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.strictEqual(
          accountRows(state)[0]?.warning,
          m.settings_account_signed_out_by_server(),
        );
        assert.deepStrictEqual(here.store.held.record, Option.none());
        assert.strictEqual(error._tag, "AccountSignedOut");
        assert.strictEqual(sentLater, sentBack);
        assert.strictEqual(vault.tokenRequests(), sentBack);
      }),
  );
});

describe("a sign-in on a phone, against the cloud stand-in", () => {
  it.effect(
    "finishes when its callback arrives after the app was killed and started again, and closes the page",
    () =>
      Effect.gen(function* () {
        const { cloud, account, store, pending, service, answer } =
          yield* signedInVault;
        yield* service.signIn;
        const params = yield* answer();

        const restarted = yield* vaultOver(cloud, store, { pending });
        const atStart = yield* restarted.service.state;
        const outcome = yield* restarted.service.receiveCallback(params);
        const state = yield* restarted.settled;

        assert.deepStrictEqual(
          atStart,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(outcome, CallbackOutcome.SignedIn());
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: readOf(account, PRO.planUntil),
              warning: Warning.None(),
            }),
          }),
        );
        assert.deepStrictEqual(restarted.browser.calls, ["close"]);
        assert.deepStrictEqual(restarted.browser.closes, ["returned-by-link"]);
        assert.strictEqual(pending.routes.size, 0);
        assert.strictEqual(pending.transactions.size, 0);
      }),
  );

  it.effect(
    "ends at the unload of the plugin, so a later callback signs no vault in",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount({ ...ADA, ...PRO }));
        const store = memoryTokenStore();
        const pending = memoryPendingStore();
        const params = yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* vaultOver(cloud, store, { pending });
            yield* first.service.signIn;
            return yield* first.answer();
          }),
        );

        const restarted = yield* vaultOver(cloud, store, { pending });
        const outcome = yield* restarted.service.receiveCallback(params);

        assert.strictEqual(pending.routes.size, 0);
        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        assert.strictEqual(restarted.tokenRequests(), 0);
      }),
  );

  it.effect(
    "ends the attempt that a killed app left when a new sign-in starts",
    () =>
      Effect.gen(function* () {
        const { cloud, store, pending, service, answer } = yield* signedInVault;
        yield* service.signIn;
        const stale = yield* answer();

        const restarted = yield* vaultOver(cloud, store, { pending });
        yield* restarted.service.signIn;
        const outcome = yield* restarted.service.receiveCallback(stale);

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        assert.strictEqual(pending.routes.size, 1);
        const state = yield* restarted.service.state;
        assert.strictEqual(state._tag, "SigningIn");
      }),
  );
});

describe("a sign-out while the cloud cannot be reached, against the cloud stand-in", () => {
  it.effect(
    "opens the sign-out page of the cloud at the sign-out, keeps the revocation and sends it at the next start, which confirms it and leaves another vault of the account signed in",
    () =>
      Effect.gen(function* () {
        const here = yield* signedInVault;
        const there = yield* vaultOver(here.cloud);
        yield* there.signedIn;
        const network = { now: true };
        const revoking = memoryRevocationStore();
        const offline = yield* vaultOver(here.cloud, here.store, {
          revokesReach: network,
          revoking,
        });
        yield* offline.signedIn;
        network.now = false;

        yield* offline.service.signOut;
        const waiting = yield* offline.service.state;
        const queued = revoking.held.record;
        const settled = yield* Deferred.make<void>();
        revoking.held.changed = Deferred.succeed(settled, undefined);
        const next = yield* vaultOver(here.cloud, here.store, { revoking });
        yield* Deferred.await(settled);

        assert.deepStrictEqual(
          waiting,
          AccountState.SignedOut({ notice: "none", revocationPending: true }),
        );
        assert.isTrue(Option.isSome(queued));
        assert.deepStrictEqual(
          offline.browser.ended.map((url) => url.split("?")[0]),
          [`${here.cloud.accountOrigin}/api/auth/oauth2/end-session`],
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(next.browser.ended, []);
        assert.deepStrictEqual(
          [offline, next].map(({ requests }) =>
            requests
              .map(({ path }) => path)
              .filter((path) => path.endsWith("/oauth2/revoke")),
          ),
          [["/api/auth/oauth2/revoke"], ["/api/auth/oauth2/revoke"]],
        );
        const restarted = yield* vaultOver(here.cloud, there.store);
        const state = yield* restarted.settled;
        assert.strictEqual(
          state._tag === "SignedIn" && state.account._tag,
          "Read",
        );
      }),
  );
});

const codeVault = Effect.gen(function* () {
  const cloud = yield* quickCodeCloud;
  const account = yield* Effect.promise(() =>
    cloud.createAccount({ ...ADA, ...PRO }),
  );
  const vault = yield* vaultOver(cloud);
  const until = (done: (state: AccountState) => boolean) =>
    vault.service.changes.pipe(
      Stream.filter((state) => done(state)),
      Stream.runHead,
      Effect.map((state) => Option.getOrThrow(state)),
    );
  const shownCode = Effect.gen(function* () {
    // The cloud measures the interval between two polls in real time.
    yield* TestClock.withLive(vault.service.signInWithCode);
    const state = yield* vault.service.state;
    assert.strictEqual(state._tag, "SigningIn");
    const code =
      state._tag === "SigningIn" && state.attempt.via._tag === "Shown"
        ? state.attempt.via.code
        : undefined;
    assert.isDefined(code);
    return code;
  });
  const answer = (userCode: string, approve: boolean) =>
    Effect.promise(() =>
      answerCode(cloud.accountOrigin, userCode, {
        email: ADA.email,
        password: PASSWORD,
        approve,
      }),
    );
  return { cloud, account, ...vault, until, shownCode, answer };
});

describe("a sign-in with a code, against the cloud stand-in", () => {
  it.effect(
    "shows the code and the address, and signs in after the researcher allows the code on another device",
    () =>
      Effect.gen(function* () {
        const { cloud, account, browser, store, until, shownCode, answer } =
          yield* codeVault;

        const code = yield* shownCode;
        yield* answer(code.userCode, true);
        const state = yield* until(
          (state) => state._tag === "SignedIn" && state.account._tag === "Read",
        );

        assert.strictEqual(
          code.verificationUri,
          `${cloud.accountOrigin}/device`,
        );
        assert.strictEqual(
          code.verificationUriComplete,
          `${cloud.accountOrigin}/device?user_code=${code.userCode}`,
        );
        assert.lengthOf(browser.opened, 0);
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: readOf(account, PRO.planUntil),
              warning: Warning.None(),
            }),
          }),
        );
        assert.isTrue(Option.isSome(store.held.record));
        const restarted = yield* vaultOver(cloud, store);
        const later = yield* restarted.settled;
        assert.deepStrictEqual(later, state);
      }),
  );

  it.effect(
    "opens the end-session page of the cloud with no ID token at a sign-out after a sign-in with a code, because the ID token of a code names no browser session; the cloud asks, returns to Obsidian after the confirmation, and the return closes the in-app browser",
    () =>
      Effect.gen(function* () {
        const { cloud, browser, service, until, shownCode, answer } =
          yield* codeVault;
        const code = yield* shownCode;
        yield* answer(code.userCode, true);
        yield* until(
          (state) => state._tag === "SignedIn" && state.account._tag === "Read",
        );

        yield* service.signOut;
        const sent = sentEndSession(browser.ended);
        const asked = yield* navigate(sent.url);
        const returned = yield* navigate(
          `${cloud.accountOrigin}/api/auth/oauth2/end-session/confirm`,
          { cookie: asked.cookie },
        );
        yield* service.receiveSignedOut(sent.state ?? undefined);

        assert.isFalse(new URL(sent.url).searchParams.has("id_token_hint"));
        assert.strictEqual(asked.status, 200);
        returnsToObsidian(returned, sent.state);
        assert.deepStrictEqual(browser.calls, ["close"]);
      }),
  );

  it.effect(
    "ends the sign-in as failed when the researcher denies the code",
    () =>
      Effect.gen(function* () {
        const { store, until, shownCode, answer } = yield* codeVault;

        const code = yield* shownCode;
        yield* answer(code.userCode, false);
        const state = yield* until((state) => state._tag === "SignedOut");

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
      }),
  );
});

describe("the files of an account in ZotLit Cloud", () => {
  const KEY = "ABCD2345";
  const PDF = new Uint8Array(4096).map((_, index) => index % 251);

  const vaultWithFile = Effect.gen(function* () {
    const cloud = yield* cloudStandIn;
    const account = yield* Effect.promise(() =>
      cloud.createAccount({ ...ADA, ...PRO }),
    );
    const stored = cloud.putFile(account.id, {
      key: KEY,
      name: "storage/../Paper.pdf",
      bytes: PDF,
    });
    const apiReaches = { now: true };
    const vault = yield* vaultOver(cloud, memoryTokenStore(), { apiReaches });
    yield* vault.signedIn;
    yield* vault.settled;
    const fileRequests = () =>
      vault.requests.filter(
        ({ url }) => url === `${cloud.apiOrigin}/v1/file_addresses`,
      ).length;
    return { cloud, account, stored, apiReaches, fileRequests, ...vault };
  });

  it.effect(
    "locates a file that ZotLit Cloud holds, with its size, md5, the base name of its stored name and an address that lasts 15 minutes",
    () =>
      Effect.gen(function* () {
        const { cloud, stored, service } = yield* vaultWithFile;
        const before = yield* serverTimeMillis;

        const location = yield* service.api.files.locate(KEY);

        assert.strictEqual(location.kind, "located");
        if (location.kind !== "located") return;
        const { url, expiresAt, ...facts } = location.file;
        assert.deepStrictEqual(facts, {
          size: PDF.byteLength,
          md5: stored.md5,
          name: "Paper.pdf",
        });
        assert.isTrue(url.startsWith(`${cloud.filesOrigin}/raw/`));
        assert.approximately(
          expiresAt - before,
          FILE_ADDRESS_SECONDS * 1000,
          2000,
        );
      }),
  );

  it.effect(
    "answers the reason of each refusal: several files, not in ZotLit Cloud, not a Zotero key, no plan and offline",
    () =>
      Effect.gen(function* () {
        const { cloud, account, apiReaches, fileRequests, service } =
          yield* vaultWithFile;
        cloud.putFile(account.id, {
          key: "ZZZZ2345",
          name: "Paper.zip",
          bytes: PDF,
          kind: "zip",
        });
        const reasonOf = (key: string) =>
          Effect.map(service.api.files.locate(key), (location) =>
            location.kind === "unavailable" ? location.reason.kind : "located",
          );

        const zip = yield* reasonOf("ZZZZ2345");
        const missing = yield* reasonOf("MMMM2345");
        const asked = fileRequests();
        const notAKey = yield* reasonOf("not a key");
        const notAsked = fileRequests() === asked;
        apiReaches.now = false;
        const offline = yield* reasonOf(KEY);
        apiReaches.now = true;
        cloud.setPlan(account.id, { planUntil: null });
        const noPlan = yield* reasonOf(KEY);

        assert.deepStrictEqual(
          { zip, missing, notAKey, notAsked, offline, noPlan },
          {
            zip: "several-files",
            missing: "not-in-source",
            notAKey: "not-in-source",
            notAsked: true,
            offline: "offline",
            noPlan: "plan-required",
          },
        );
      }),
  );
});

describe("a ranged source over a file in ZotLit Cloud", () => {
  const KEY = "ABCD2345";
  const PDF = new Uint8Array(4096).map((_, index) => (index * 7) % 251);
  const ETAG = `"${createHash("md5").update(PDF).digest("hex")}"`;

  const sourceOf = Effect.gen(function* () {
    const cloud = yield* cloudStandIn;
    const account = yield* Effect.promise(() =>
      cloud.createAccount({ ...ADA, ...PRO }),
    );
    cloud.putFile(account.id, { key: KEY, name: "Paper.pdf", bytes: PDF });
    const vault = yield* vaultOver(cloud);
    yield* vault.signedIn;
    yield* vault.settled;
    const reads: {
      readonly headers: Readonly<Record<string, string>>;
      readonly init: RequestInit;
    }[] = [];
    const r2Reaches = { now: true };
    const forged: (Response | ((init: RequestInit) => Promise<Response>))[] =
      [];
    const send: typeof fetch = (input, init = {}) => {
      reads.push({
        headers: Object.fromEntries(new Headers(init.headers)),
        init,
      });
      const answer = forged.shift();
      if (typeof answer === "function") return answer(init);
      if (answer) return Promise.resolve(answer);
      return r2Reaches.now
        ? fetch(input, init)
        : Promise.reject(new TypeError("Failed to fetch"));
    };
    const answer = yield* openCloudFile(vault.service.api.files, KEY).pipe(
      Effect.provide([
        Layer.effectDiscard(Effect.void).pipe(
          Layer.provide(transportOver(send)),
        ),
        Layer.provide(
          layerFileHttpClient,
          Layer.succeed(FetchHttpClient.Fetch, send),
        ),
      ]),
    );
    assert.strictEqual(answer.kind, "file");
    if (answer.kind !== "file" || answer.source.kind !== "ranged")
      return assert.fail("ZotLit Cloud gave no ranged source");
    const locates = () =>
      vault.requests.filter(
        ({ url }) => url === `${cloud.apiOrigin}/v1/file_addresses`,
      ).length;
    return {
      cloud,
      account,
      source: answer.source,
      reads,
      r2Reaches,
      forged,
      locates,
    };
  });

  const failureOf = (read: Effect.Effect<Uint8Array, SourceReadFailed>) =>
    Effect.map(Effect.flip(read), ({ reason }) => reason);

  const STALL = Duration.seconds(30);

  const stallArmed = TestClock.testClockWith((clock) =>
    Effect.gen(function* () {
      const at = clock.currentTimeMillisUnsafe() + Duration.toMillis(STALL);
      while (!clock.stateUnsafe().sleeps.some(([deadline]) => deadline === at))
        yield* Effect.yieldNow;
    }),
  );

  const until = (done: () => boolean) =>
    Effect.gen(function* () {
      while (!done()) yield* Effect.yieldNow;
    });

  type BodyKind = "byte stream" | "chunks";

  const slowBody = (
    contentRange = "bytes 10-109/4096",
    kind: BodyKind = "byte stream",
    etag: string | null = ETAG,
  ) => {
    let body!: {
      enqueue: (bytes: Uint8Array<ArrayBuffer>) => void;
      close: () => void;
      error: (reason: unknown) => void;
      byobRequest?: { respond: (written: number) => void } | null;
    };
    const start = (controller: typeof body) => {
      body = controller;
    };
    const response = new Response(
      kind === "byte stream"
        ? new ReadableStream({ type: "bytes", start })
        : new ReadableStream<Uint8Array>({ start }),
      {
        status: 206,
        headers: {
          "content-range": contentRange,
          ...(etag === null ? {} : { etag }),
        },
      },
    );
    return {
      response,
      send: (bytes: Uint8Array) => body.enqueue(bytes.slice()),
      end: () => {
        body.close();
        body.byobRequest?.respond(0);
      },
      fail: () => body.error(new TypeError("network error")),
    };
  };

  const noAnswer = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () =>
        reject(new DOMException("The request was aborted", "AbortError")),
      );
    });

  const told = () => {
    const arrived: number[] = [];
    return {
      arrived,
      tell: Effect.provideService(BytesHeld, (bytes) =>
        Effect.sync(() => {
          arrived.push(bytes);
        }),
      ),
    };
  };

  const outcome = (fiber: Fiber.Fiber<Uint8Array, SourceReadFailed>) => {
    const exit = fiber.pollUnsafe();
    if (exit === undefined) return "waiting";
    if (Exit.isSuccess(exit)) return "read";
    return Option.match(Exit.findErrorOption(exit), {
      onNone: () => "interrupted",
      onSome: ({ reason }) => reason,
    });
  };

  it.effect(
    "reads the exact bytes of each range with one ranged GET to R2 that carries no credential of the account, in a new buffer each time",
    () =>
      Effect.gen(function* () {
        const { source, reads, locates } = yield* sourceOf;

        const first = yield* source.read(10, 100);
        const again = yield* source.read(10, 100);
        const last = yield* source.read(PDF.byteLength - 96, 96);

        assert.deepStrictEqual(
          { size: source.size, first, again, last },
          {
            size: PDF.byteLength,
            first: PDF.slice(10, 110),
            again: PDF.slice(10, 110),
            last: PDF.slice(-96),
          },
        );
        assert.notStrictEqual(first.buffer, again.buffer);
        assert.strictEqual(locates(), 1);
        assert.deepStrictEqual(
          reads.map(({ headers, init }) => ({
            range: headers.range,
            authorization: headers.authorization,
            cookie: headers.cookie,
            credentials: init.credentials,
            redirect: init.redirect,
            cache: init.cache,
          })),
          ["bytes=10-109", "bytes=10-109", "bytes=4000-4095"].map((range) => ({
            range,
            authorization: undefined,
            cookie: undefined,
            credentials: "omit" as const,
            redirect: "error" as const,
            cache: "no-store" as const,
          })),
        );
      }),
  );

  it.effect.each(bodyCases)(
    "keeps only verified Cloud bytes for %s replies",
    (mode) =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        const store = yield* makeFileStore(memoryStoreFolder());
        const owner = {
          attachmentKey: KEY,
          itemKey: "WXYZ6789",
          name: "Paper.pdf",
        };
        const presence = yield* store.open(source, owner);
        const options = {
          store,
          file: source,
          owner,
          presence,
          network: Effect.succeed(source),
        };
        const view = yield* storeBackedSource(options);
        const half = PDF.length / 2;
        for (const start of [0, half, 0, half]) {
          const { body, headers } = bodyAnswer(mode, PDF, {
            start,
            end: start + half,
          });
          forged.push(new Response(body, { status: 206, headers }));
        }
        yield* view.read(0, half);
        const next = yield* Effect.exit(view.read(half, half));
        yield* view.idle;
        if (mode === "first untagged" || mode === "replacement")
          assert.isTrue(Exit.isFailure(next));
        const preview = yield* store.read(source, 0, 1);
        assert.deepStrictEqual(preview, Option.none());
        const kept = yield* Effect.exit(
          fillFile(options, () => Effect.void, {
            rangeBytes: half,
            concurrentRanges: 1,
          }),
        );
        const valid = mode === "correct" || mode === "untagged";
        assert.strictEqual(Exit.isSuccess(kept), valid);
        const stored = yield* store.read(source, 0, PDF.length);
        const after = yield* store.open(source, owner);
        assert.deepStrictEqual(
          stored,
          valid ? Option.some(PDF) : Option.none(),
        );
        if (!valid) assert.isEmpty(after);
      }),
  );

  it.effect.each([4096, 2048])(
    "rejects a replacement without storage when the last %i bytes arrive",
    (length) =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        const offset = PDF.length - length;
        if (offset > 0) yield* source.read(0, offset);
        forged.push(
          new Response(new Uint8Array(length).fill(177), {
            status: 206,
            headers: {
              "content-range": `bytes ${offset}-4095/4096`,
              etag: ETAG,
            },
          }),
        );
        const reason = yield* failureOf(source.read(offset, length));
        assert.strictEqual(reason, "changed");
        const retry = yield* source.read(0, PDF.length);
        assert.deepStrictEqual(retry, PDF);
      }),
  );

  it.effect.each([
    ["wrong end", "bytes 10-108/4096", 99, "range-end"],
    ["short", "bytes 10-109/4096", 99, "range-end"],
    ["surplus", "bytes 10-109/4096", 101, "range-end"],
    ["wrong total", "bytes 10-109/4097", 100, "size"],
  ] as const)(
    "reports a %s Cloud range to both previews and the store",
    ([, header, length, reason]) =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        const store = yield* makeFileStore(memoryStoreFolder());
        const backed = yield* storeBackedSource({
          file: source,
          store,
          presence: presenceOf([]),
          network: Effect.succeed(source),
        });
        const checks: unknown[] = [];
        store.invalidations.add((_, check) => checks.push(check));
        for (const view of [directPreview(store, source), backed]) {
          yield* view.read(0, 10);
          let closed = 0;
          watchFile(store, source)(() => closed++);
          watchFile(store, source)(() => closed++);
          forged.push(
            new Response(PDF.slice(10, 10 + length), {
              status: 206,
              headers: { "content-range": header, etag: ETAG },
            }),
          );
          yield* Effect.flip(view.read(10, 100));
          assert.strictEqual(closed, 2);
          assert.deepStrictEqual(checks.splice(0), [
            { _tag: "Rejected", reason },
          ]);
        }
      }),
  );

  it.effect.each(["direct", "stored"] as const)(
    "keeps both fresh previews open across a 503 and retries the failed Cloud range (%s)",
    (mode) =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        const store = yield* makeFileStore(memoryStoreFolder());
        const view =
          mode === "direct"
            ? directPreview(store, source)
            : yield* storeBackedSource({
                file: source,
                store,
                presence: presenceOf([]),
                network: Effect.succeed(source),
              });
        const checks: unknown[] = [];
        store.invalidations.add((_, check) => checks.push(check));
        let closed = 0;
        view.onInvalidated(() => closed++);
        watchFile(store, source)(() => closed++);
        yield* view.read(0, 10);
        forged.push(new Response(null, { status: 503 }));
        yield* Effect.flip(view.read(10, PDF.length - 10));
        const retry = yield* view.read(10, PDF.length - 10);
        assert.deepStrictEqual(Array.from(retry), Array.from(PDF.slice(10)));
        assert.strictEqual(closed, 0);
        assert.deepStrictEqual(checks, []);
      }),
  );

  it.effect("checks the interval across separate Cloud reads", () =>
    Effect.gen(function* () {
      const { source, forged } = yield* sourceOf;
      for (const { header, from, length, valid } of rangeAnswers(
        10,
        110,
        PDF.length,
      )) {
        forged.push(
          new Response(PDF.slice(from, from + length), {
            status: 206,
            headers: header ? { "content-range": header } : {},
          }),
        );
        const read = source.read(10, 100);
        const answer = yield* valid ? read : failureOf(read);
        assert.deepStrictEqual(answer, valid ? PDF.slice(10, 110) : "failed");
      }
    }),
  );

  it.effect("rejects a changed ETag across separate Cloud reads", () =>
    Effect.gen(function* () {
      const { source, forged } = yield* sourceOf;
      yield* source.read(0, 10);
      forged.push(
        new Response(PDF.slice(0, 100), {
          status: 206,
          headers: {
            "content-range": "bytes 10-109/4096",
            etag: '"replacement"',
          },
        }),
      );
      const reason = yield* failureOf(source.read(10, 100));
      assert.strictEqual(reason, "changed");
    }),
  );

  it.effect(
    "fails a read as failed when R2 answers bytes that are not the asked range of the located file",
    () =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        const partial = (bytes: Uint8Array, contentRange?: string) =>
          new Response(bytes.slice(), {
            status: 206,
            headers:
              contentRange === undefined
                ? {}
                : { "content-range": contentRange },
          });
        const answers = {
          whole: new Response(PDF.slice(), { status: 200 }),
          short: partial(PDF.slice(10, 109), "bytes 10-109/4096"),
          otherRange: partial(PDF.slice(0, 100), "bytes 0-99/4096"),
          otherTotal: partial(PDF.slice(10, 110), "bytes 10-109/99999"),
          noContentRange: partial(PDF.slice(10, 110)),
          unparsable: partial(PDF.slice(10, 110), "bytes 10-109/*"),
          wholeStatus: new Response(PDF.slice(10, 110), {
            status: 200,
            headers: { "content-range": "bytes 10-109/4096" },
          }),
        };

        const reasons: Record<string, SourceReadFailed["reason"]> = {};
        for (const [name, response] of Object.entries(answers)) {
          forged.push(response);
          reasons[name] = yield* failureOf(source.read(10, 100));
        }

        assert.deepStrictEqual(
          reasons,
          Object.fromEntries(
            Object.keys(answers).map((name) => [name, "failed"]),
          ),
        );
      }),
  );

  it.effect(
    "reads a range that runs past the end up to the end, as R2 clamps it, and fails a read that starts at the end",
    () =>
      Effect.gen(function* () {
        const { source, reads } = yield* sourceOf;

        const tail = yield* source.read(PDF.byteLength - 96, 200);
        const past = yield* failureOf(source.read(PDF.byteLength, 10));

        assert.deepStrictEqual(
          { tail, past, ranges: reads.map(({ headers }) => headers.range) },
          {
            tail: PDF.slice(-96),
            past: "failed",
            ranges: ["bytes=4000-4199", "bytes=4096-4105"],
          },
        );
      }),
  );

  it.effect(
    "asks ZotLit Cloud once for a new address before reads that start after the address expired",
    () =>
      Effect.gen(function* () {
        const { source, locates } = yield* sourceOf;

        yield* TestClock.adjust(Duration.seconds(FILE_ADDRESS_SECONDS + 1));
        const [one, two] = yield* Effect.all(
          [source.read(0, 64), source.read(64, 64)],
          { concurrency: 2 },
        );

        assert.deepStrictEqual(
          [one, two],
          [PDF.slice(0, 64), PDF.slice(64, 128)],
        );
        assert.strictEqual(locates(), 2);
      }),
  );

  it.effect(
    "asks for a new address when R2 refuses the address in the middle of a read, and reads on",
    () =>
      Effect.gen(function* () {
        const { cloud, source, locates } = yield* sourceOf;

        cloud.refuseNext("file", { status: 403 });
        const bytes = yield* source.read(100, 200);

        assert.deepStrictEqual(bytes, PDF.slice(100, 300));
        assert.strictEqual(locates(), 2);
      }),
  );

  it.effect(
    "fails a read as refused when R2 refuses the new address too or when the plan ended, and as offline when R2 cannot be reached",
    () =>
      Effect.gen(function* () {
        const { cloud, account, source, r2Reaches } = yield* sourceOf;

        cloud.refuseNext("file", { status: 403 });
        cloud.refuseNext("file", { status: 403 });
        const refusedTwice = yield* failureOf(source.read(0, 10));
        r2Reaches.now = false;
        const offline = yield* failureOf(source.read(0, 10));
        r2Reaches.now = true;
        cloud.setPlan(account.id, { planUntil: null });
        yield* TestClock.adjust(Duration.seconds(FILE_ADDRESS_SECONDS + 1));
        const planEnded = yield* failureOf(source.read(0, 10));

        assert.deepStrictEqual(
          { refusedTwice, offline, planEnded },
          { refusedTwice: "refused", offline: "offline", planEnded: "refused" },
        );
      }),
  );

  it.effect(
    "fails a read as changed when R2 no longer holds the address and ZotLit Cloud answers a file with another md5, with one request for a new address",
    () =>
      Effect.gen(function* () {
        const { cloud, account, source, locates } = yield* sourceOf;

        cloud.putFile(account.id, {
          key: KEY,
          name: "Paper.pdf",
          bytes: PDF.slice(1),
        });
        const changed = yield* failureOf(source.read(0, 10));

        assert.deepStrictEqual(
          { changed, locates: locates() },
          { changed: "changed", locates: 2 },
        );
      }),
  );

  it.effect(
    "fails a read as gone when R2 no longer holds the address and ZotLit Cloud no longer holds the file, with one request for a new address",
    () =>
      Effect.gen(function* () {
        const { cloud, account, source, locates } = yield* sourceOf;

        cloud.removeFile(account.id, KEY);
        const removed = yield* failureOf(source.read(0, 10));

        assert.deepStrictEqual(
          { removed, locates: locates() },
          { removed: "gone", locates: 2 },
        );
      }),
  );

  it.effect(
    "fails a read as changed when a new address names another size of the file",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() =>
          cloud.createAccount({ ...ADA, ...PRO }),
        );
        cloud.putFile(account.id, { key: KEY, name: "Paper.pdf", bytes: PDF });
        const vault = yield* vaultOver(cloud);
        yield* vault.signedIn;
        yield* vault.settled;
        let located = 0;
        const files = {
          locate: (key: string) =>
            Effect.map(vault.service.api.files.locate(key), (location) =>
              location.kind === "located" && located++ > 0
                ? {
                    ...location,
                    file: { ...location.file, size: location.file.size + 1 },
                  }
                : location,
            ),
        };
        const answer = yield* openCloudFile(files, KEY).pipe(
          Effect.provide(layerFileHttpClient),
        );
        if (answer.kind !== "file" || answer.source.kind !== "ranged")
          return assert.fail("ZotLit Cloud gave no ranged source");

        yield* TestClock.adjust(Duration.seconds(FILE_ADDRESS_SECONDS + 1));
        const resized = yield* failureOf(answer.source.read(0, 10));

        assert.strictEqual(resized, "changed");
      }),
  );

  it.effect(
    "fails a read as failed when R2 answers the range with no body",
    () =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        forged.push(
          new Response(null, {
            status: 206,
            headers: { "content-range": "bytes 10-109/4096" },
          }),
        );

        const failure = yield* failureOf(source.read(10, 100));

        assert.strictEqual(failure, "failed");
      }),
  );

  it.effect(
    "tells how many bytes of its range a read holds as they arrive from R2, before the read ends",
    () =>
      Effect.gen(function* () {
        const { source, forged, reads } = yield* sourceOf;
        const body = slowBody();
        forged.push(body.response);
        const { arrived, tell } = told();

        const read = yield* Effect.forkChild(tell(source.read(10, 100)));
        yield* until(() => reads.length === 1);
        body.send(PDF.slice(10, 50));
        yield* until(() => arrived.length === 1);
        yield* stallArmed;
        const midway = [...arrived];
        body.send(PDF.slice(50, 110));
        body.end();
        const bytes = yield* Fiber.join(read);

        assert.deepStrictEqual(
          { midway, arrived, bytes },
          { midway: [40], arrived: [40, 100], bytes: PDF.slice(10, 110) },
        );
      }),
  );

  const reading = (
    { source, forged, reads }: Effect.Success<typeof sourceOf>,
    offset = 10,
  ) => {
    const last = offset + 99;
    const held: number[] = [];
    const read = source.read(offset, 100).pipe(
      Effect.provideService(BytesHeld, (bytes) =>
        Effect.sync(() => {
          held.push(bytes);
        }),
      ),
    );
    const broken = Effect.fnUntraced(function* (
      [from, to]: readonly [number, number],
      end: "fail" | "stall" | "stop" = "fail",
      etag: string | null = ETAG,
    ) {
      const body = slowBody(`bytes ${from}-${last}/4096`, "byte stream", etag);
      forged.push(body.response);
      const asked = reads.length;
      const told = held.length;
      const fiber = yield* Effect.forkChild(read);
      yield* until(() => reads.length > asked);
      if (to > from) {
        body.send(PDF.slice(from, to));
        yield* until(() => held.length > told || outcome(fiber) !== "waiting");
      }
      if (end === "stop") yield* Fiber.interrupt(fiber);
      else if (end === "fail") body.fail();
      else if (outcome(fiber) === "waiting") {
        yield* stallArmed;
        yield* TestClock.adjust(STALL);
      }
      yield* until(() => outcome(fiber) !== "waiting");
      return outcome(fiber);
    });
    return {
      held,
      read,
      broken,
      asked: () => reads.map(({ headers }) => headers.range),
      rising: () =>
        held.every((bytes, at) => at === 0 || bytes >= held[at - 1]!),
    };
  };

  it.effect(
    "asks R2 only for the rest of a range whose body broke at a quarter or at nine tenths, and gives the whole range",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const results: unknown[] = [];
        for (const [offset, sent] of [
          [10, 25],
          [1000, 90],
        ] as const) {
          const range = reading(setup, offset);
          const broke = yield* range.broken([offset, offset + sent]);
          const bytes = yield* range.read;
          results.push({
            broke,
            bytes,
            held: range.held.at(-1),
            rising: range.rising(),
          });
        }

        assert.deepStrictEqual(
          {
            results,
            asked: setup.reads.map(({ headers }) => headers.range),
          },
          {
            results: [10, 1000].map((offset) => ({
              broke: "failed",
              bytes: PDF.slice(offset, offset + 100),
              held: 100,
              rising: true,
            })),
            asked: [
              "bytes=10-109",
              "bytes=35-109",
              "bytes=1000-1099",
              "bytes=1090-1099",
            ],
          },
        );
      }),
  );

  it.effect(
    "asks R2 after each break only for the bytes that the range still lacks: after two breaks and after a stall",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);

        const outcomes = [
          yield* range.broken([10, 40]),
          yield* range.broken([40, 70]),
          yield* range.broken([70, 90], "stall"),
        ];
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          {
            outcomes,
            asked: range.asked(),
            bytes,
            held: range.held.at(-1),
            rising: range.rising(),
          },
          {
            outcomes: ["failed", "failed", "stalled"],
            asked: [
              "bytes=10-109",
              "bytes=40-109",
              "bytes=70-109",
              "bytes=90-109",
            ],
            bytes: PDF.slice(10, 110),
            held: 100,
            rising: true,
          },
        );
      }),
  );

  it.effect(
    "continues a broken range at a new address when R2 refuses the old one",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);

        const broke = yield* range.broken([10, 60]);
        setup.cloud.refuseNext("file", { status: 403 });
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          { broke, bytes, asked: range.asked(), locates: setup.locates() },
          {
            broke: "failed",
            bytes: PDF.slice(10, 110),
            asked: ["bytes=10-109", "bytes=60-109", "bytes=60-109"],
            locates: 2,
          },
        );
      }),
  );

  it.effect(
    "fails the rest of a range as changed when its answer carries another ETag, lets the held bytes go, and reads the whole range the next time",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);

        const outcomes = [
          yield* range.broken([10, 50]),
          yield* range.broken([50, 50], "fail", '"another"'),
        ];
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          {
            outcomes,
            told: range.held.slice(0, 2),
            asked: range.asked(),
            bytes,
          },
          {
            outcomes: ["failed", "changed"],
            told: [40, 0],
            asked: ["bytes=10-109", "bytes=50-109", "bytes=10-109"],
            bytes: PDF.slice(10, 110),
          },
        );
      }),
  );

  it.effect(
    "keeps the held bytes of a range when R2 answers its rest with another range, and asks for the rest again",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);

        const broke = yield* range.broken([10, 50]);
        setup.forged.push(
          new Response(PDF.slice(10, 110), {
            status: 206,
            headers: { "content-range": "bytes 10-109/4096", etag: ETAG },
          }),
        );
        const otherRange = yield* failureOf(range.read);
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          { broke, otherRange, asked: range.asked(), bytes },
          {
            broke: "failed",
            otherRange: "failed",
            asked: ["bytes=10-109", "bytes=50-109", "bytes=50-109"],
            bytes: PDF.slice(10, 110),
          },
        );
      }),
  );

  it.effect(
    "holds nothing of a read that was stopped or of an answer with no ETag: the next read asks for the whole range",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);

        const outcomes = [
          yield* range.broken([10, 50], "fail", null),
          yield* range.broken([10, 50], "stop"),
          yield* range.broken([10, 30]),
          yield* range.broken([30, 60], "stop"),
        ];
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          { outcomes, asked: range.asked(), bytes },
          {
            outcomes: ["failed", "interrupted", "failed", "interrupted"],
            asked: [
              "bytes=10-109",
              "bytes=10-109",
              "bytes=10-109",
              "bytes=30-109",
              "bytes=10-109",
            ],
            bytes: PDF.slice(10, 110),
          },
        );
      }),
  );

  it.effect.each(["byte stream", "chunks"] as const)(
    "refuses a surplus byte in a later chunk before publishing a Cloud PDF (%s)",
    (kind) =>
      Effect.gen(function* () {
        const { source, forged } = yield* sourceOf;
        const store = yield* makeFileStore(memoryStoreFolder());
        const owner = {
          attachmentKey: KEY,
          itemKey: "WXYZ6789",
          name: "Paper.pdf",
        };
        const presence = yield* store.open(source, owner);
        const view = yield* storeBackedSource({
          store,
          file: source,
          presence,
          network: Effect.succeed(source),
        });
        const body = slowBody("bytes 0-4095/4096", kind);
        body.send(PDF);
        body.send(Uint8Array.of(1));
        body.end();
        forged.push(body.response);
        const reason = yield* failureOf(view.read(0, PDF.length));
        const saved = yield* store.read(source, 0, PDF.length);
        assert.strictEqual(reason, "failed");
        assert.deepStrictEqual(saved, Option.none());
      }),
  );

  it.effect(
    "requires EOF after the exact range and retries from scratch if the stream breaks, stalls or sends surplus bytes",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);
        const tails = {
          breaks: (body: ReturnType<typeof slowBody>) => body.fail(),
          stalls: () => {},
          "runs on": (body: ReturnType<typeof slowBody>) =>
            body.send(PDF.slice(110, 120)),
        };

        const outcomes: Record<string, string> = {};
        for (const [name, tail] of Object.entries(tails)) {
          const body = slowBody();
          setup.forged.push(body.response);
          const asked = setup.reads.length;
          const fiber = yield* Effect.forkChild(range.read);
          yield* until(() => setup.reads.length > asked);
          const before = range.held.length;
          body.send(PDF.slice(10, 110));
          yield* until(
            () => range.held.length > before || outcome(fiber) !== "waiting",
          );
          tail(body);
          yield* TestClock.adjust(STALL);
          yield* until(() => outcome(fiber) !== "waiting");
          outcomes[name] = outcome(fiber);
        }
        const longer = slowBody("bytes 10-109/4096", "chunks");
        setup.forged.push(longer.response);
        const runsPast = yield* Effect.forkChild(range.read);
        yield* until(() => setup.reads.length === 4);
        longer.send(PDF.slice(10, 50));
        longer.send(PDF.slice(50, 120));
        yield* until(() => outcome(runsPast) !== "waiting");
        outcomes["runs past"] = outcome(runsPast);
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          { outcomes, told: range.held.at(-1), asked: range.asked(), bytes },
          {
            outcomes: {
              breaks: "failed",
              stalls: "stalled",
              "runs on": "failed",
              "runs past": "failed",
            },
            told: 100,
            asked: Array.from({ length: 5 }, () => "bytes=10-109"),
            bytes: PDF.slice(10, 110),
          },
        );
      }),
  );

  it.effect(
    "gives two reads of one range at once a request each, and after both break continues the one that holds more",
    () =>
      Effect.gen(function* () {
        const setup = yield* sourceOf;
        const range = reading(setup);
        const bodies = [slowBody(), slowBody()] as const;
        setup.forged.push(...bodies.map(({ response }) => response));

        const reads = [
          yield* Effect.forkChild(range.read),
          yield* Effect.forkChild(range.read),
        ];
        yield* until(() => setup.reads.length === 2);
        bodies[0].send(PDF.slice(10, 30));
        bodies[1].send(PDF.slice(10, 70));
        yield* until(() => range.held.length === 2);
        bodies[1].fail();
        yield* until(() => outcome(reads[1]!) !== "waiting");
        bodies[0].fail();
        yield* until(() => outcome(reads[0]!) !== "waiting");
        const bytes = yield* range.read;

        assert.deepStrictEqual(
          { outcomes: reads.map(outcome), asked: range.asked(), bytes },
          {
            outcomes: ["failed", "failed"],
            asked: ["bytes=10-109", "bytes=10-109", "bytes=70-109"],
            bytes: PDF.slice(10, 110),
          },
        );
      }),
  );

  it.effect(
    "fails a read as stalled and cancels its request when R2 sends no byte for 30 seconds inside the body",
    () =>
      Effect.gen(function* () {
        const { source, forged, reads } = yield* sourceOf;
        const kinds: BodyKind[] = ["byte stream", "chunks"];
        const results: unknown[] = [];
        for (const [index, kind] of kinds.entries()) {
          const offset = 10 + index * 200;
          const body = slowBody(`bytes ${offset}-${offset + 99}/4096`, kind);
          forged.push(body.response);
          const { arrived, tell } = told();
          const read = yield* Effect.forkChild(tell(source.read(offset, 100)));
          yield* until(() => reads.length === results.length + 1);
          yield* TestClock.adjust(Duration.seconds(10));
          body.send(PDF.slice(offset, offset + 40));
          yield* until(() => arrived.length === 1);
          yield* stallArmed;
          yield* TestClock.adjust(Duration.subtract(STALL, Duration.millis(1)));
          const before = outcome(read);
          yield* TestClock.adjust(Duration.millis(1));
          yield* until(() => outcome(read) !== "waiting");
          results.push({
            kind,
            before,
            after: outcome(read),
            aborted: reads.at(-1)?.init.signal?.aborted,
          });
          yield* Fiber.interrupt(read);
        }

        assert.deepStrictEqual(
          results,
          kinds.map((kind) => ({
            kind,
            before: "waiting",
            after: "stalled",
            aborted: true,
          })),
        );
      }),
  );

  it.effect(
    "fails a read as stalled and aborts its request when R2 sends no answer for 30 seconds",
    () =>
      Effect.gen(function* () {
        const { source, forged, reads } = yield* sourceOf;
        forged.push(noAnswer);

        const read = yield* Effect.forkChild(source.read(10, 100));
        yield* until(() => reads.length === 1);
        yield* stallArmed;
        yield* TestClock.adjust(Duration.subtract(STALL, Duration.millis(1)));
        const before = outcome(read);
        yield* TestClock.adjust(Duration.millis(1));
        yield* until(() => outcome(read) !== "waiting");
        const after = outcome(read);
        const aborted = reads.at(-1)?.init.signal?.aborted;
        yield* Fiber.interrupt(read);

        assert.deepStrictEqual(
          { before, after, aborted },
          { before: "waiting", after: "stalled", aborted: true },
        );
      }),
  );

  it.effect(
    "reads on while R2 sends one byte each 25 seconds, for more than 3 minutes from the request",
    () =>
      Effect.gen(function* () {
        const { source, forged, reads } = yield* sourceOf;
        const body = slowBody("bytes 10-17/4096");
        let answer = () => {};
        forged.push(
          () =>
            new Promise<Response>((resolve) => {
              answer = () => resolve(body.response);
            }),
        );
        const started = yield* Clock.currentTimeMillis;

        const { arrived, tell } = told();
        const read = yield* Effect.forkChild(tell(source.read(10, 8)));
        yield* until(() => reads.length === 1);
        yield* stallArmed;
        yield* TestClock.adjust(Duration.seconds(25));
        answer();
        for (let at = 10; at < 18; at++) {
          yield* stallArmed;
          yield* TestClock.adjust(Duration.seconds(25));
          body.send(PDF.slice(at, at + 1));
          yield* until(() => arrived.length === at - 9);
        }
        body.end();
        const bytes = yield* Fiber.join(read);

        assert.deepStrictEqual(
          { bytes, ms: (yield* Clock.currentTimeMillis) - started },
          { bytes: PDF.slice(10, 18), ms: 225_000 },
        );
      }),
  );

  it.effect(
    "cancels the request of a read that is stopped while it waits for R2, and fails no read as stalled",
    () =>
      Effect.gen(function* () {
        const { source, forged, reads } = yield* sourceOf;
        const body = slowBody();
        forged.push(noAnswer, body.response);

        const { arrived, tell } = told();
        const beforeAnswer = yield* Effect.forkChild(source.read(10, 100));
        yield* until(() => reads.length === 1);
        const inBody = yield* Effect.forkChild(tell(source.read(10, 100)));
        yield* until(() => reads.length === 2);
        body.send(PDF.slice(10, 50));
        yield* until(() => arrived.length === 1);
        yield* TestClock.adjust(Duration.seconds(10));
        yield* Fiber.interrupt(beforeAnswer);
        yield* Fiber.interrupt(inBody);
        yield* TestClock.adjust(Duration.times(STALL, 2));

        assert.deepStrictEqual(
          {
            outcomes: [outcome(beforeAnswer), outcome(inBody)],
            aborted: reads.map(({ init }) => init.signal?.aborted),
          },
          { outcomes: ["interrupted", "interrupted"], aborted: [true, true] },
        );
      }),
  );

  it.effect("answers the reason when ZotLit Cloud does not hold the file", () =>
    Effect.gen(function* () {
      const cloud = yield* cloudStandIn;
      yield* Effect.promise(() => cloud.createAccount({ ...ADA, ...PRO }));
      const vault = yield* vaultOver(cloud);
      yield* vault.signedIn;
      yield* vault.settled;

      const answer = yield* openCloudFile(vault.service.api.files, KEY).pipe(
        Effect.provide(layerFileHttpClient),
      );

      assert.deepStrictEqual(answer, {
        kind: "unavailable",
        reason: { kind: "not-in-source" },
      });
    }),
  );
});

describe("a source that reads a file of ZotLit Cloud through the attachment store", () => {
  const KEY = "ABCD2345";
  const PDF = new Uint8Array(4096).map((_, index) => (index * 7) % 251);

  const storeAndCloud = Effect.gen(function* () {
    const cloud = yield* cloudStandIn;
    const account = yield* Effect.promise(() =>
      cloud.createAccount({ ...ADA, ...PRO }),
    );
    cloud.putFile(account.id, { key: KEY, name: "Paper.pdf", bytes: PDF });
    const vault = yield* vaultOver(cloud);
    yield* vault.signedIn;
    yield* vault.settled;
    const ranges: (string | null)[] = [];
    const send: typeof fetch = (input, init = {}) => {
      ranges.push(new Headers(init.headers).get("range"));
      return fetch(input, init);
    };
    const network = cloudSource(vault.service.api.files, KEY).pipe(
      Effect.provide(
        Layer.provide(
          layerFileHttpClient,
          Layer.succeed(FetchHttpClient.Fetch, send),
        ),
      ),
    );
    const store = yield* makeFileStore(memoryStoreFolder());
    const located = yield* vault.service.api.files.locate(KEY);
    if (located.kind !== "located")
      return assert.fail("ZotLit Cloud does not hold the file");
    const file = { md5: located.file.md5, size: located.file.size };
    const locates = () =>
      vault.requests.filter(
        ({ url }) => url === `${cloud.apiOrigin}/v1/file_addresses`,
      ).length;
    return { cloud, account, store, file, network, ranges, locates };
  });

  it.effect(
    "asks R2 for each range until a whole verified PDF is available to the next view",
    () =>
      Effect.gen(function* () {
        const { store, file, network, ranges, locates } = yield* storeAndCloud;
        const owner = {
          attachmentKey: KEY,
          itemKey: "WXYZ6789",
          name: "Paper.pdf",
        };
        const open = Effect.gen(function* () {
          const presence = yield* store.open(file, owner);
          return yield* storeBackedSource({ store, file, presence, network });
        });
        const locatedBefore = locates();
        const source = yield* open;
        const first = yield* source.read(512, 3072);
        const again = yield* source.read(512, 3072);
        const whole = yield* source.read(0, PDF.length);
        yield* store.close(file);
        const reopened = yield* open;
        const cached = yield* reopened.read(512, 3072);
        yield* store.close(file);

        const slice = PDF.slice(512, 3584);
        assert.deepStrictEqual(
          { first, again, whole, cached },
          {
            first: slice,
            again: slice,
            whole: PDF,
            cached: slice,
          },
        );
        assert.deepStrictEqual(ranges, [
          "bytes=512-3583",
          "bytes=512-3583",
          "bytes=0-4095",
        ]);
        assert.strictEqual(locates() - locatedBefore, 1);
      }),
  );

  it.effect(
    "fails a read as gone when ZotLit Cloud no longer holds the file, and as refused when the plan ended",
    () =>
      Effect.gen(function* () {
        const { cloud, account, network } = yield* storeAndCloud;

        cloud.setPlan(account.id, { planUntil: null });
        const planEnded = yield* Effect.flip(network);
        cloud.removeFile(account.id, KEY);
        cloud.setPlan(account.id, PRO);
        const gone = yield* Effect.flip(network);

        assert.deepStrictEqual(
          [planEnded.reason, gone.reason],
          ["refused", "gone"],
        );
      }),
  );
});
