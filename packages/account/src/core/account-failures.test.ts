import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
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
  Scope,
  Stream,
} from "effect";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { OAUTH_CLIENT_ID } from "@zotlit/cloud-contract";
import { CLIENT_VERSION_HEADER } from "@zotlit/cloud-contract";

import { Account, layerAccount } from "./account.ts";
import type { CloudConfig } from "./cloud.ts";
import type { PendingRoute } from "./ports.ts";
import { BrowserOpenFailed } from "./ports.ts";
import type { ReadFailure, SettledNotice } from "./state.ts";
import { AccountRead, AccountState, CallbackOutcome } from "./state.ts";

import {
  memoryPendingStore,
  memoryRevocationStore,
  memoryTokenStore,
  recordingBrowser,
} from "#__fixtures__/ports.ts";
import {
  answers,
  SCRIPTED_CLOUD,
  scriptedCloud,
} from "#__fixtures__/scripted-cloud.ts";

const VAULT = "vault-a";
const SECRETS = {
  code: "CodeMarker",
  access: "AccessMarker",
  refresh: "RefreshMarker",
  body: "BodyMarker",
};
const ME = {
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  planUntil: null,
};
const TOKENS = {
  access_token: SECRETS.access,
  refresh_token: SECRETS.refresh,
  token_type: "Bearer",
  expires_in: 900,
};
const granted = answers.json(200, TOKENS);
const rejected = answers.json(400, { error: "invalid_grant" });

const LATER: CloudConfig = {
  accountOrigin: "https://later-account.test",
  apiOrigin: "https://later-api.test",
  apiAudience: "https://later-api.test/",
  issuer: "https://later-account.test/api/auth",
};
const recordOf = (refreshToken: string, { issuer } = SCRIPTED_CLOUD) =>
  JSON.stringify({ version: 1, refreshToken, issuer });
const STORED = recordOf(SECRETS.refresh);

interface VaultStart {
  readonly record?: string;
  readonly revocations?: string;
  readonly revoke?: Scripted;
  readonly token?: Scripted;
  readonly me?: Scripted;
}

const vaultWith = Effect.fnUntraced(function* (
  routes: readonly PendingRoute[] = [],
  { record, revocations, revoke, token, me }: VaultStart = {},
) {
  const cloud = scriptedCloud();
  if (token) cloud.script.token = token;
  if (revoke) cloud.script.revoke = revoke;
  if (me) cloud.script.me = me;
  const store = memoryTokenStore(record);
  const revoking = memoryRevocationStore(revocations);
  const pending = memoryPendingStore();
  for (const route of routes) pending.routes.set(route.state, route);
  const browser = recordingBrowser();
  const origins = { now: SCRIPTED_CLOUD };
  const context = yield* Layer.build(
    layerAccount({
      vaultId: VAULT,
      clientVersion: "2.3.0",
      config: Effect.sync(() => origins.now),
    }).pipe(
      Layer.provide([
        store.layer,
        revoking.layer,
        pending.layer,
        browser.layer,
        Layer.succeed(HttpClient.HttpClient, cloud.client),
      ]),
    ),
  );
  const service = Context.get(context, Account);
  const settled = service.changes.pipe(
    Stream.filter(
      (state) =>
        !(state._tag === "SignedIn" && state.account._tag === "Loading"),
    ),
    Stream.runHead,
    Effect.map((state) => Option.getOrThrow(state)),
  );
  const callback = () => {
    const url = new URL(browser.opened.at(-1)!);
    return {
      state: url.searchParams.get("state")!,
      code: SECRETS.code,
      iss: SCRIPTED_CLOUD.issuer,
    };
  };
  const signedIn = Effect.gen(function* () {
    cloud.script.token = granted;
    cloud.script.me = answers.json(200, ME);
    yield* service.signIn;
    yield* service.receiveCallback(callback());
  });
  return {
    cloud,
    pending,
    browser,
    origins,
    service,
    store,
    revoking,
    settled,
    callback,
    signedIn,
  };
});
const vault = Effect.suspend(() => vaultWith());

const accessExpires = TestClock.adjust(Duration.minutes(16));

const gate = <E = never>() =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void, E>();
    return {
      reached: Deferred.await(reached),
      release,
      held: Effect.andThen(
        Deferred.succeed(reached, undefined),
        Deferred.await(release),
      ),
    };
  });

describe("an api call with no usable token", () => {
  it.effect("fails as signed out before a request leaves", () =>
    Effect.gen(function* () {
      const { cloud, service } = yield* vault;

      const error = yield* Effect.flip(service.api.me);

      assert.strictEqual(error._tag, "AccountSignedOut");
      assert.lengthOf(cloud.requests, 0);
    }),
  );

  it.effect(
    "signs the vault out with the reason to sign in again when the cloud rejects the refresh token",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        cloud.script.token = rejected;

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountSignedOut");
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "ended" }),
        );
        const kept = store.held.record;
        assert.deepStrictEqual(kept, Option.none());
        const sent = cloud.requests.length;
        const next = yield* Effect.flip(service.api.me);
        assert.strictEqual(next._tag, "AccountSignedOut");
        assert.lengthOf(cloud.requests, sent);
      }),
  );

  it.effect.each([
    [
      "the cloud rejects the refresh token",
      { token: rejected, refusesWrites: false },
    ],
    [
      "the record of the refresh cannot be saved",
      { token: granted, refusesWrites: true },
    ],
  ] as const)(
    "signs the vault out and sends no further refresh when %s and the record cannot be cleared",
    ([, { token, refusesWrites }]) =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        cloud.script.token = token;
        store.held.refusesWrites = refusesWrites;
        store.held.refusesClears = true;

        const ended = yield* Effect.flip(service.api.me);
        const sent = cloud.requests.length;
        const next = yield* Effect.flip(service.api.me);

        assert.strictEqual(ended._tag, "AccountSignedOut");
        assert.strictEqual(next._tag, "AccountSignedOut");
        assert.lengthOf(cloud.requests, sent);
        assert.deepStrictEqual(store.held.record, Option.some(STORED));
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "ended" }),
        );
      }),
  );

  it.effect(
    "refreshes the access token from thirty seconds before it expires",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        const before = cloud.tokenRequests().length;

        yield* TestClock.adjust(Duration.seconds(869));
        yield* service.api.me;
        const early = cloud.tokenRequests().length;
        yield* TestClock.adjust(Duration.seconds(1));
        yield* service.api.me;

        assert.strictEqual(early, before);
        assert.lengthOf(cloud.tokenRequests(), before + 1);
      }),
  );

  it.effect(
    "fails the call and the calls that wait behind it when the outcome of the refresh is unknown, with one refresh request",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        const lost = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(
          Deferred.await(lost),
          answers.transport,
        );
        const before = cloud.tokenRequests().length;

        const first = yield* Effect.forkChild(Effect.flip(service.api.me));
        const second = yield* Effect.forkChild(Effect.flip(service.api.me));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Deferred.succeed(lost, undefined);
        const errors = yield* Fiber.joinAll([first, second]);

        assert.deepStrictEqual(
          errors.map(({ _tag }) => _tag),
          ["AccountRefreshUnsettled", "AccountRefreshUnsettled"],
        );
        assert.lengthOf(cloud.tokenRequests(), before + 1);
        assert.lengthOf(cloud.apiRequests(), 1);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );
});

describe("the token answer of the cloud", () => {
  const exchangeWith = (answer: Scripted) =>
    Effect.gen(function* () {
      const { cloud, service, store, callback } = yield* vault;
      cloud.script.token = answer;
      cloud.script.me = answers.json(200, ME);
      yield* service.signIn;
      const outcome = yield* service.receiveCallback(callback());
      const state = yield* service.state;
      const kept = store.held.record;
      return { outcome, state, kept };
    });

  it.effect.each([
    ["no refresh token", { ...TOKENS, refresh_token: undefined }],
    ["no access token", { ...TOKENS, access_token: "" }],
    ["no token type", { ...TOKENS, token_type: undefined }],
    ["another token type", { ...TOKENS, token_type: "mac" }],
    ["no lifetime", { ...TOKENS, expires_in: undefined }],
    ["a lifetime of zero", { ...TOKENS, expires_in: 0 }],
    ["a lifetime below zero", { ...TOKENS, expires_in: -60 }],
  ] as const)(
    "fails the sign-in and keeps no token for an answer with %s",
    ([, answer]) =>
      Effect.gen(function* () {
        const { outcome, state, kept } = yield* exchangeWith(
          answers.json(200, answer),
        );

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "exchange" }),
        );
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "failed" }),
        );
        assert.deepStrictEqual(kept, Option.none());
      }),
  );

  it.effect.each([
    ["the token type in another letter case", { token_type: "bearer" }],
    ["a lifetime of thirty days", { expires_in: 30 * 24 * 60 * 60 }],
  ] as const)("signs in for an answer with %s", ([, change]) =>
    Effect.gen(function* () {
      const { outcome } = yield* exchangeWith(
        answers.json(200, { ...TOKENS, ...change }),
      );

      assert.strictEqual(outcome._tag, "SignedIn");
    }),
  );

  it.effect(
    "fails the call and keeps the tokens it has for a refresh answer with no refresh token",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const before = store.held.record;
        yield* accessExpires;
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          access_token: "another access token",
          refresh_token: undefined,
        });

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountRefreshUnsettled");
        const after = store.held.record;
        assert.deepStrictEqual(after, before);
        assert.lengthOf(cloud.apiRequests(), 1);
      }),
  );
});

describe("a Cancel while the sign-in completes", () => {
  it.effect(
    "ends the attempt, so the token answer that comes after it signs no vault in",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, callback } = yield* vault;
        const release = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(Deferred.await(release), granted);
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;

        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* service.cancelSignIn;
        yield* Deferred.succeed(release, undefined);
        const outcome = yield* Fiber.join(completion);

        assert.deepStrictEqual(outcome, CallbackOutcome.Withdrawn());
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        const kept = store.held.record;
        assert.deepStrictEqual(kept, Option.none());
        const error = yield* Effect.flip(service.api.me);
        assert.strictEqual(error._tag, "AccountSignedOut");
        assert.lengthOf(cloud.apiRequests(), 0);
      }),
  );

  it.effect(
    "ends the attempt, so a failed exchange that comes after it writes no failure line",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vault;
        const release = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(Deferred.await(release), rejected);
        yield* service.signIn;

        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* service.cancelSignIn;
        yield* Deferred.succeed(release, undefined);
        const outcome = yield* Fiber.join(completion);

        assert.deepStrictEqual(outcome, CallbackOutcome.Withdrawn());
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
      }),
  );

  it.effect(
    "starts a new attempt after it, and the answer of the first attempt leaves the new wait as it is",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vault;
        const release = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(Deferred.await(release), granted);
        yield* service.signIn;
        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* service.cancelSignIn;
        yield* service.signIn;
        const waiting = yield* service.state;

        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(completion);

        const state = yield* service.state;
        assert.strictEqual(waiting._tag, "SigningIn");
        assert.deepStrictEqual(state, waiting);
      }),
  );

  it.effect(
    "signs in with a new attempt after it, and the answer of the first attempt leaves the new session as it is",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, callback } = yield* vault;
        const release = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(Deferred.await(release), granted);
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;
        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* service.cancelSignIn;
        yield* service.signIn;
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          refresh_token: "SecondRefresh",
        });
        const second = yield* service.receiveCallback(callback());

        yield* Deferred.succeed(release, undefined);
        const first = yield* Fiber.join(completion);

        assert.deepStrictEqual(second, CallbackOutcome.SignedIn());
        assert.deepStrictEqual(first, CallbackOutcome.Withdrawn());
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
        const kept = store.held.record;
        assert.deepStrictEqual(kept, Option.some(recordOf("SecondRefresh")));
        const me = yield* service.api.me;
        assert.strictEqual(me.account.email, ME.account.email);
      }),
  );

  it.effect(
    "waits for the store write of the sign-in that completes, so the state and the record agree",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, callback } = yield* vault;
        const write = yield* gate();
        store.held.writing = write.held;
        cloud.script.token = granted;
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;
        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* write.reached;
        const cancel = yield* Effect.forkChild(service.cancelSignIn);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const during = yield* service.state;

        yield* Deferred.succeed(write.release, undefined);
        const outcome = yield* Fiber.join(completion);
        yield* Fiber.join(cancel);

        assert.strictEqual(during._tag, "SigningIn");
        assert.deepStrictEqual(outcome, CallbackOutcome.SignedIn());
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
        const kept = store.held.record;
        assert.deepStrictEqual(kept, Option.some(STORED));
      }),
  );
});

describe("the browser page of a sign-in attempt", () => {
  it.effect(
    "closes the page at a Cancel only after the pending open of its attempt has settled",
    () =>
      Effect.gen(function* () {
        const { browser, service } = yield* vault;
        const open = yield* gate<BrowserOpenFailed>();
        browser.page.opening = open.held;
        const signIn = yield* Effect.forkChild(service.signIn);
        yield* open.reached;
        const cancel = yield* Effect.forkChild(service.cancelSignIn);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const during = [...browser.calls];
        const state = yield* service.state;

        yield* Deferred.succeed(open.release, undefined);
        yield* Fiber.join(signIn);
        yield* Fiber.join(cancel);

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.deepStrictEqual(during, []);
        assert.deepStrictEqual(browser.calls, ["open", "close"]);
      }),
  );

  it.effect(
    "opens the page of a new attempt after the close of the cancelled attempt whose open was pending, and the new attempt owns it",
    () =>
      Effect.gen(function* () {
        const { browser, service } = yield* vault;
        const open = yield* gate<BrowserOpenFailed>();
        browser.page.opening = open.held;
        const first = yield* Effect.forkChild(service.signIn);
        yield* open.reached;
        browser.page.opening = Effect.void;
        const cancel = yield* Effect.forkChild(service.cancelSignIn);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const second = yield* Effect.forkChild(service.signIn);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        yield* Deferred.succeed(open.release, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(cancel);
        yield* Fiber.join(second);

        assert.deepStrictEqual(browser.calls, ["open", "close", "open"]);
        const state = yield* service.state;
        assert.strictEqual(
          state._tag === "SigningIn" && state.attempt.id,
          new URL(browser.opened[1]!).searchParams.get("state"),
        );
        yield* service.cancelSignIn;
        assert.deepStrictEqual(browser.calls, [
          "open",
          "close",
          "open",
          "close",
        ]);
      }),
  );

  it.effect(
    "sends no close at a Cancel whose pending open then fails, because the attempt owns no page",
    () =>
      Effect.gen(function* () {
        const { browser, service } = yield* vault;
        const open = yield* gate<BrowserOpenFailed>();
        browser.page.opening = open.held;
        const signIn = yield* Effect.forkChild(service.signIn);
        yield* open.reached;
        const cancel = yield* Effect.forkChild(service.cancelSignIn);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;

        yield* Deferred.fail(open.release, BrowserOpenFailed.make({}));
        yield* Fiber.join(signIn);
        yield* Fiber.join(cancel);

        assert.deepStrictEqual(browser.calls, []);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
      }),
  );

  it.effect(
    "closes the page at a callback that arrives after the sign-in expired",
    () =>
      Effect.gen(function* () {
        const { browser, service, callback } = yield* vault;
        yield* service.signIn;
        yield* TestClock.adjust(Duration.minutes(11));

        const outcome = yield* service.receiveCallback(callback());

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "expired" }),
        );
        assert.deepStrictEqual(browser.calls, ["open", "close"]);
      }),
  );

  it.effect(
    "sends a close at the unload of the plugin while the open of its attempt is pending",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const { browser, service } = yield* Scope.provide(vault, scope);
        const open = yield* gate<BrowserOpenFailed>();
        browser.page.opening = open.held;
        const signIn = yield* Effect.forkChild(service.signIn);
        yield* open.reached;

        yield* Scope.close(scope, Exit.void);

        assert.lengthOf(browser.opened, 1);
        assert.deepStrictEqual(browser.calls, ["close"]);
        yield* Fiber.interrupt(signIn);
      }),
  );

  it.effect.each([
    ["no attempt started", "none"],
    ["the callback of the attempt was consumed", "consumed"],
    ["the page did not open", "refused"],
  ] as const)(
    "sends no close at the unload of the plugin when %s",
    ([, ended]) =>
      Effect.gen(function* () {
        const browser = yield* Effect.scoped(
          Effect.gen(function* () {
            const started = yield* vault;
            if (ended === "consumed") yield* started.signedIn;
            if (ended === "refused") {
              started.browser.page.refusesOpen = true;
              yield* started.service.signIn;
            }
            return started.browser;
          }),
        );

        assert.deepStrictEqual(
          browser.calls,
          ended === "consumed" ? ["open", "close"] : [],
        );
      }),
  );

  it.effect(
    "closes the page when the callback of its attempt is consumed, for a sign-in and for a refusal",
    () =>
      Effect.gen(function* () {
        const { browser, service, callback, signedIn } = yield* vault;
        yield* signedIn;
        yield* service.signOut;
        yield* service.signIn;
        yield* service.receiveCallback({ ...callback(), code: undefined });

        assert.deepStrictEqual(browser.calls, [
          "open",
          "close",
          "open",
          "close",
        ]);
      }),
  );

  it.effect(
    "closes the page at a Cancel, before the next attempt opens its page",
    () =>
      Effect.gen(function* () {
        const { browser, service } = yield* vault;
        yield* service.signIn;
        yield* service.cancelSignIn;
        yield* service.signIn;

        assert.deepStrictEqual(browser.calls, ["open", "close", "open"]);
      }),
  );

  it.effect(
    "leaves the page of the current attempt open at a callback that is not its own: a cancelled attempt, an unknown state, another vault, another issuer",
    () =>
      Effect.gen(function* () {
        const { browser, pending, service, callback } = yield* vault;
        yield* service.signIn;
        const cancelled = callback();
        yield* service.cancelSignIn;
        yield* service.signIn;
        pending.routes.set("state-b", {
          state: "state-b",
          vaultId: "vault-b",
          expires: Number.MAX_SAFE_INTEGER,
        });
        const before = [...browser.calls];

        const outcomes = yield* Effect.forEach(
          [
            cancelled,
            { ...callback(), state: "unknown" },
            { ...callback(), state: "state-b" },
            { ...callback(), iss: LATER.issuer },
          ],
          (params) => service.receiveCallback(params),
          { concurrency: 1 },
        );

        assert.deepStrictEqual(
          outcomes.map(
            (outcome) => outcome._tag === "Failed" && outcome.reason,
          ),
          ["unknown-state", "unknown-state", "other-vault", "issuer"],
        );
        assert.deepStrictEqual(browser.calls, before);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SigningIn");
      }),
  );

  it.effect("closes the page when the plugin unloads during the wait", () =>
    Effect.gen(function* () {
      const browser = yield* Effect.scoped(
        Effect.gen(function* () {
          const started = yield* vault;
          yield* started.service.signIn;
          return started.browser;
        }),
      );

      assert.deepStrictEqual(browser.calls, ["open", "close"]);
    }),
  );

  it.effect(
    "ends the attempt as failed when the page does not open, with no route, no transaction and no page to close",
    () =>
      Effect.gen(function* () {
        const { browser, pending, service } = yield* vault;
        browser.page.refusesOpen = true;

        yield* service.signIn;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "failed" }),
        );
        assert.strictEqual(pending.routes.size, 0);
        assert.strictEqual(pending.transactions.size, 0);
        assert.deepStrictEqual(browser.calls, []);
        browser.page.refusesOpen = false;
        yield* service.signIn;
        const next = yield* service.state;
        assert.strictEqual(next._tag, "SigningIn");
      }),
  );
});

describe("the requests of the account", () => {
  it.effect(
    "names the api audience as resource in the authorize URL and in each token request",
    () =>
      Effect.gen(function* () {
        const { cloud, browser, service, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        yield* service.reload;

        assert.strictEqual(
          new URL(browser.opened[0]!).searchParams.get("resource"),
          SCRIPTED_CLOUD.apiAudience,
        );
        assert.deepStrictEqual(
          cloud.tokenRequests().map(({ body }) => {
            const form = new URLSearchParams(body);
            return [form.get("grant_type"), form.get("resource")];
          }),
          [
            ["authorization_code", SCRIPTED_CLOUD.apiAudience],
            ["refresh_token", SCRIPTED_CLOUD.apiAudience],
          ],
        );
      }),
  );

  it.effect(
    "starts no sign-in and sends no request when the account address is plain HTTP on another computer",
    () =>
      Effect.gen(function* () {
        const { cloud, browser, origins, service } = yield* vault;
        origins.now = {
          ...SCRIPTED_CLOUD,
          accountOrigin: "http://account.test",
          issuer: "http://account.test/api/auth",
        };

        yield* service.signIn;

        assert.lengthOf(browser.opened, 0);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.lengthOf(cloud.requests, 0);
      }),
  );

  it.effect(
    "sends the plugin version and the access token with an api request",
    () =>
      Effect.gen(function* () {
        const { cloud, signedIn } = yield* vault;
        yield* signedIn;

        assert.deepStrictEqual(
          cloud.apiRequests().map(({ url, headers }) => ({
            url,
            version: headers[CLIENT_VERSION_HEADER],
            authorization: headers["authorization"],
          })),
          [
            {
              url: `${SCRIPTED_CLOUD.apiOrigin}/me`,
              version: "2.3.0",
              authorization: `Bearer ${SECRETS.access}`,
            },
          ],
        );
      }),
  );
});

describe("a callback for a state that the vault does not wait for", () => {
  const unknown = {
    state: "a-state-of-no-sign-in",
    code: SECRETS.code,
    iss: SCRIPTED_CLOUD.issuer,
  };

  it.effect("keeps the wait with its attempt", () =>
    Effect.gen(function* () {
      const { cloud, service, callback } = yield* vault;
      cloud.script.token = granted;
      cloud.script.me = answers.json(200, ME);
      yield* service.signIn;
      const waiting = yield* service.state;

      const outcome = yield* service.receiveCallback(unknown);

      assert.deepStrictEqual(
        outcome,
        CallbackOutcome.Failed({ reason: "unknown-state" }),
      );
      const state = yield* service.state;
      assert.strictEqual(waiting._tag, "SigningIn");
      assert.deepStrictEqual(state, waiting);
      assert.lengthOf(cloud.requests, 0);
      const genuine = yield* service.receiveCallback(callback());
      assert.strictEqual(genuine._tag, "SignedIn");
    }),
  );

  it.effect("keeps a signed-in account", () =>
    Effect.gen(function* () {
      const { service, signedIn } = yield* vault;
      yield* signedIn;
      const before = yield* service.state;

      yield* service.receiveCallback(unknown);

      const after = yield* service.state;
      assert.strictEqual(before._tag, "SignedIn");
      assert.deepStrictEqual(after, before);
    }),
  );

  it.effect(
    "keeps the wait with its attempt when a route of this vault names another state",
    () =>
      Effect.gen(function* () {
        const { cloud, pending, service, callback } = yield* vault;
        cloud.script.token = granted;
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;
        const waiting = yield* service.state;
        pending.routes.set(unknown.state, {
          state: unknown.state,
          vaultId: VAULT,
          expires: 60_000,
        });

        const outcome = yield* service.receiveCallback(unknown);

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        const state = yield* service.state;
        assert.deepStrictEqual(state, waiting);
        assert.lengthOf(cloud.requests, 0);
        const genuine = yield* service.receiveCallback(callback());
        assert.strictEqual(genuine._tag, "SignedIn");
      }),
  );
});

describe("a callback of the attempt that grants no code", () => {
  it.effect.each([
    ["an error other than a denial", { error: "server_error" }],
    ["no code", { code: undefined }],
  ] as const)(
    "ends the sign-in as refused, with no token request, for %s",
    ([, change]) =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vault;
        cloud.script.token = granted;
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;

        const outcome = yield* service.receiveCallback({
          ...callback(),
          ...change,
        });

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "refused" }),
        );
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "failed" }),
        );
        assert.lengthOf(cloud.requests, 0);
      }),
  );
});

describe("the records of a sign-in", () => {
  it.effect.each([
    ["a refused sign-in", { error: "server_error" }, answers.transport],
    ["a failed exchange", {}, rejected],
    ["a lost exchange", {}, answers.transport],
  ] as const)("are gone after %s", ([, extra, token]) =>
    Effect.gen(function* () {
      const { cloud, pending, service, callback } = yield* vault;
      cloud.script.token = token;
      yield* service.signIn;

      const outcome = yield* service.receiveCallback({
        ...callback(),
        ...extra,
      });

      assert.strictEqual(outcome._tag, "Failed");
      assert.strictEqual(pending.routes.size, 0);
      assert.strictEqual(pending.transactions.size, 0);
      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "failed" }),
      );
    }),
  );

  it.effect(
    "of this vault are removed at start-up when they expired, and a live one of this vault and the records of other vaults stay",
    () =>
      Effect.gen(function* () {
        const route = (state: string, vaultId: string, expires: number) => ({
          state,
          vaultId,
          expires,
        });
        const { pending } = yield* vaultWith([
          route("expired-here", VAULT, 0),
          route("live-here", VAULT, 60_000),
          route("live-there", "vault-b", 60_000),
        ]);

        assert.deepStrictEqual(
          [...pending.routes.keys()],
          ["live-here", "live-there"],
        );
      }),
  );

  it.effect(
    "of this vault are all removed at a start-up that restores a session",
    () =>
      Effect.gen(function* () {
        const { pending } = yield* vaultWith(
          [
            { state: "live-here", vaultId: VAULT, expires: 60_000 },
            { state: "live-there", vaultId: "vault-b", expires: 60_000 },
          ],
          { record: STORED, me: answers.json(200, ME), token: granted },
        );

        assert.deepStrictEqual([...pending.routes.keys()], ["live-there"]);
      }),
  );
});

describe("the state of the account", () => {
  it.effect(
    "shows the account as loading from the token answer until the first read ends",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vault;
        const release = yield* Deferred.make<void>();
        cloud.script.token = granted;
        cloud.script.me = Effect.andThen(
          Deferred.await(release),
          answers.json(200, ME),
        );
        yield* service.signIn;

        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const before = yield* service.state;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(completion);
        const after = yield* service.state;

        assert.deepStrictEqual(
          before,
          AccountState.SignedIn({ account: AccountRead.Loading() }),
        );
        assert.strictEqual(
          after._tag === "SignedIn" && after.account._tag,
          "Read",
        );
      }),
  );

  it.effect("keeps a signed-in account when a sign-in is asked for", () =>
    Effect.gen(function* () {
      const { browser, pending, service, signedIn } = yield* vault;
      yield* signedIn;
      const before = yield* service.state;

      yield* service.signIn;

      const after = yield* service.state;
      assert.strictEqual(before._tag, "SignedIn");
      assert.deepStrictEqual(after, before);
      assert.lengthOf(browser.opened, 1);
      assert.strictEqual(pending.routes.size, 0);
      const me = yield* service.api.me;
      assert.strictEqual(me.account.email, ME.account.email);
    }),
  );

  it.effect(
    "keeps the cloud that the sign-in started with for the api requests and the refresh of its session, and takes changed origins at the next sign-in",
    () =>
      Effect.gen(function* () {
        const { cloud, browser, origins, service, signedIn } = yield* vault;
        yield* signedIn;
        const later = {
          accountOrigin: "https://later-account.test",
          apiOrigin: "https://later-api.test",
          apiAudience: "https://later-api.test/",
          issuer: "https://later-account.test/api/auth",
        };
        origins.now = later;
        const sent = cloud.requests.length;

        yield* service.api.me;
        yield* accessExpires;
        yield* service.api.me;
        cloud.script.token = rejected;
        yield* accessExpires;
        yield* Effect.flip(service.api.me);
        yield* service.signIn;

        assert.deepStrictEqual(
          cloud.requests.slice(sent).map(({ url }) => url),
          [
            `${SCRIPTED_CLOUD.apiOrigin}/me`,
            `${SCRIPTED_CLOUD.issuer}/oauth2/token`,
            `${SCRIPTED_CLOUD.apiOrigin}/me`,
            `${SCRIPTED_CLOUD.issuer}/oauth2/token`,
          ],
        );
        assert.isTrue(
          browser.opened
            .at(-1)
            ?.startsWith(`${later.issuer}/oauth2/authorize?`),
        );
      }),
  );

  it.effect(
    "sends the code to the cloud that the sign-in started with when the origins change before the callback",
    () =>
      Effect.gen(function* () {
        const { cloud, origins, service, callback } = yield* vault;
        cloud.script.token = granted;
        yield* service.signIn;
        const later = {
          accountOrigin: "https://later-account.test",
          apiOrigin: "https://later-api.test",
          apiAudience: "https://later-api.test/",
          issuer: "https://later-account.test/api/auth",
        };
        origins.now = later;

        const fromLater = yield* service.receiveCallback({
          ...callback(),
          iss: later.issuer,
        });
        yield* service.receiveCallback(callback());
        yield* Effect.exit(service.api.me);

        assert.deepStrictEqual(
          fromLater,
          CallbackOutcome.Failed({ reason: "issuer" }),
        );
        assert.deepStrictEqual(
          cloud.requests
            .map(({ url }) => url)
            .filter((url) => url.endsWith("/me")),
          [`${SCRIPTED_CLOUD.apiOrigin}/me`, `${SCRIPTED_CLOUD.apiOrigin}/me`],
        );
        assert.deepStrictEqual(
          cloud
            .tokenRequests()
            .map(({ url, body }) => [
              url,
              new URLSearchParams(body).get("resource"),
            ]),
          [
            [
              `${SCRIPTED_CLOUD.issuer}/oauth2/token`,
              SCRIPTED_CLOUD.apiAudience,
            ],
          ],
        );
      }),
  );
});

const restartedVault = (start: VaultStart = {}) =>
  vaultWith([], {
    record: STORED,
    token: granted,
    me: answers.json(200, ME),
    ...start,
  });

describe("a vault that starts with a stored session", () => {
  it.effect(
    "shows the account as loading, then the account, after one refresh and one read",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, settled } = yield* restartedVault();

        const atStart = yield* service.state;
        const state = yield* settled;

        assert.deepStrictEqual(
          atStart,
          AccountState.SignedIn({ account: AccountRead.Loading() }),
        );
        assert.strictEqual(
          state._tag === "SignedIn" && state.account._tag,
          "Read",
        );
        assert.deepStrictEqual(
          cloud.requests.map(({ url }) => url),
          [
            `${SCRIPTED_CLOUD.issuer}/oauth2/token`,
            `${SCRIPTED_CLOUD.apiOrigin}/me`,
          ],
        );
        assert.strictEqual(
          new URLSearchParams(cloud.tokenRequests()[0]?.body).get(
            "refresh_token",
          ),
          SECRETS.refresh,
        );
        assert.deepStrictEqual(store.held.record, Option.some(STORED));
      }),
  );

  it.effect(
    "keeps the record and shows the connection line with Refresh when the cloud cannot be reached, and reads the account at the next Refresh",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, settled } = yield* restartedVault({
          token: answers.transport,
        });

        const offline = yield* settled;
        cloud.script.token = granted;
        yield* service.reload;
        const online = yield* service.state;

        assert.deepStrictEqual(
          offline,
          AccountState.SignedIn({
            account: AccountRead.Unread({ failure: "connection" }),
          }),
        );
        assert.deepStrictEqual(store.held.record, Option.some(STORED));
        assert.strictEqual(
          online._tag === "SignedIn" && online.account._tag,
          "Read",
        );
        assert.lengthOf(cloud.tokenRequests(), 2);
      }),
  );

  it.effect(
    "signs out with the reason to sign in again and removes the record when the cloud rejects the refresh token",
    () =>
      Effect.gen(function* () {
        const { cloud, store, settled } = yield* restartedVault({
          token: rejected,
        });

        const state = yield* settled;

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "ended" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.lengthOf(cloud.requests, 1);
      }),
  );

  it.effect.each<[string, VaultStart, ReadFailure]>([
    [
      "the read does not reach the cloud",
      { me: answers.transport },
      "connection",
    ],
    [
      "the read fails at the cloud",
      { me: answers.text(500, SECRETS.body) },
      "other",
    ],
    [
      "the cloud refuses the access token",
      { me: answers.json(401, { _tag: "Unauthorized" }) },
      "other",
    ],
    [
      "the refresh fails at the cloud",
      { token: answers.text(500, SECRETS.body) },
      "other",
    ],
  ])(
    "keeps the record and shows the account as unread when %s",
    ([, start, failure]) =>
      Effect.gen(function* () {
        const { store, settled } = yield* restartedVault(start);

        const state = yield* settled;

        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({ account: AccountRead.Unread({ failure }) }),
        );
        assert.deepStrictEqual(store.held.record, Option.some(STORED));
      }),
  );

  it.effect.each([
    ["text that is no record", "not a record"],
    [
      "a record of another version",
      STORED.replace('"version":1', '"version":2'),
    ],
    ["a record with no refresh token", recordOf("")],
    ["a record with no issuer", STORED.replace("issuer", "origin")],
    ["a record of another issuer", recordOf(SECRETS.refresh, LATER)],
  ])("starts signed out, with no request, and removes %s", ([, record]) =>
    Effect.gen(function* () {
      const { cloud, service, store } = yield* restartedVault({ record });

      const state = yield* service.state;
      yield* Effect.yieldNow;

      assert.deepStrictEqual(state, AccountState.SignedOut({ notice: "none" }));
      assert.deepStrictEqual(store.held.record, Option.none());
      assert.lengthOf(cloud.requests, 0);
    }),
  );

  it.effect(
    "signs out with the reason to sign in again, with no token request, when the record is gone at the next refresh",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        store.held.record = Option.none();
        yield* accessExpires;
        const sent = cloud.requests.length;

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountSignedOut");
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "ended" }),
        );
        assert.lengthOf(cloud.requests, sent);
      }),
  );

  it.effect(
    "signs out with the reason to sign in again, with no request, when the record at the next refresh belongs to another issuer",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        store.held.record = Option.some(recordOf("AnotherMarker", LATER));
        yield* accessExpires;
        const sent = cloud.requests.length;

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountSignedOut");
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "ended" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.lengthOf(cloud.requests, sent);
      }),
  );

  it.effect(
    "signs out with the reason to sign in again when the record of a refresh cannot be saved, and sends the replaced refresh token to no endpoint",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        store.held.refusesWrites = true;

        const unsaved = yield* Effect.flip(service.api.me);
        store.held.refusesWrites = false;
        const sent = cloud.requests.length;
        const next = yield* Effect.flip(service.api.me);
        yield* service.signOut;

        assert.strictEqual(unsaved._tag, "AccountSignedOut");
        assert.strictEqual(next._tag, "AccountSignedOut");
        assert.lengthOf(cloud.tokenRequests(), 2);
        assert.lengthOf(cloud.requests, sent);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "ended" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
      }),
  );
});

describe("a sign-out", () => {
  it.effect(
    "removes the record and the session, keeps the refresh token until the cloud confirms its revocation at the cloud of the session",
    () =>
      Effect.gen(function* () {
        const { cloud, origins, service, store, revoking, signedIn } =
          yield* vault;
        yield* signedIn;
        origins.now = LATER;
        const seen: Option.Option<string>[] = [];
        const queued: boolean[] = [];
        cloud.script.revoke = Effect.suspend(() => {
          seen.push(store.held.record);
          queued.push(Option.isSome(revoking.held.record));
          return answers.json(200, {});
        });

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(seen, [Option.none()]);
        assert.deepStrictEqual(queued, [true]);
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(
          cloud
            .revokeRequests()
            .map(({ url, body }) => [
              url,
              Object.fromEntries(new URLSearchParams(body)),
            ]),
          [
            [
              `${SCRIPTED_CLOUD.issuer}/oauth2/revoke`,
              {
                client_id: OAUTH_CLIENT_ID,
                token: SECRETS.refresh,
                token_type_hint: "refresh_token",
              },
            ],
          ],
        );
        const sent = cloud.requests.length;
        const error = yield* Effect.flip(service.api.me);
        assert.strictEqual(error._tag, "AccountSignedOut");
        assert.lengthOf(cloud.requests, sent);
      }),
  );

  it.effect.each<[string, Scripted]>([
    ["does not answer", answers.transport],
    ["fails", answers.text(500, SECRETS.body)],
    ["asks for a later try", answers.json(429, { error: "slow_down" })],
    ["times out the request", answers.json(408, {})],
  ])(
    "leaves the vault signed out, with no record, and keeps the refresh token for a later try when the revocation endpoint %s",
    ([, revoke]) =>
      Effect.gen(function* () {
        const { cloud, service, store, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = revoke;

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoke-retry", revocation: 1 }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.isTrue(Option.isSome(revoking.held.record));
        assert.lengthOf(cloud.revokeRequests(), 1);
        const error = yield* Effect.flip(service.api.me);
        assert.strictEqual(error._tag, "AccountSignedOut");
      }),
  );

  it.effect(
    "counts the revocation as confirmed and keeps no refresh token when the revocation endpoint refuses the token as revoked, because the token is no longer valid",
    () =>
      Effect.gen(function* () {
        const { cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.json(400, { error: "invalid_request" });

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 1);
      }),
  );

  it.effect(
    "shows no revocation row, keeps no refresh token and opens the sign-out page of the cloud when the revocation endpoint refuses the client, because a second try gets the same answer",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.json(401, { error: "invalid_client" });

        yield* service.signOut;
        yield* service.retryRevocation;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 1);
        assert.deepStrictEqual(browser.ended, [
          `${SCRIPTED_CLOUD.issuer}/oauth2/end-session`,
        ]);
      }),
  );

  it.effect(
    "waits for a refresh that is with the cloud, then revokes the refresh token of its answer, and the vault stays signed out",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        const answered = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(
          Deferred.await(answered),
          answers.json(200, { ...TOKENS, refresh_token: "RotatedMarker" }),
        );
        cloud.script.revoke = answers.json(200, {});

        const read = yield* Effect.forkChild(Effect.exit(service.api.me));
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const leaving = yield* Effect.forkChild(service.signOut);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        const during = yield* service.state;
        yield* Deferred.succeed(answered, undefined);
        yield* Fiber.join(leaving);
        yield* Fiber.join(read);

        assert.strictEqual(during._tag, "SignedIn");
        assert.lengthOf(cloud.revokeRequests(), 1);
        assert.strictEqual(
          new URLSearchParams(cloud.revokeRequests()[0]?.body).get("token"),
          "RotatedMarker",
        );
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
      }),
  );

  it.effect("does nothing while no account is signed in", () =>
    Effect.gen(function* () {
      const { cloud, service } = yield* vault;

      yield* service.signOut;
      yield* service.signIn;
      const waiting = yield* service.state;
      yield* service.signOut;

      const state = yield* service.state;
      assert.deepStrictEqual(state, waiting);
      assert.lengthOf(cloud.requests, 0);
    }),
  );

  it.effect(
    "stays signed in, with the record and no revocation, when the record cannot be cleared, and signs out at the next request",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.json(200, {});
        const signedInState = yield* service.state;
        store.held.refusesClears = true;

        yield* service.signOut;

        const kept = yield* service.state;
        assert.deepStrictEqual(kept, signedInState);
        assert.isTrue(Option.isSome(store.held.record));
        assert.lengthOf(cloud.revokeRequests(), 0);
        const me = yield* service.api.me;
        assert.strictEqual(me.account.email, ME.account.email);
        store.held.refusesClears = false;
        yield* service.signOut;
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 1);
      }),
  );

  it.effect(
    "sends no revocation and keeps no refresh token whose refresh has no known outcome, and opens the sign-out page of the cloud",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, store, revoking, signedIn } =
          yield* vault;
        yield* signedIn;
        yield* accessExpires;
        cloud.script.token = answers.transport;
        cloud.script.revoke = answers.json(200, {});
        yield* Effect.flip(service.api.me);

        yield* service.signOut;
        yield* service.retryRevocation;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 0);
        assert.deepStrictEqual(browser.ended, [
          `${SCRIPTED_CLOUD.issuer}/oauth2/end-session`,
        ]);
      }),
  );

  it.effect(
    "revokes the refresh token of a good refresh that came after a refresh with no known outcome",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        cloud.script.token = answers.transport;
        cloud.script.revoke = answers.json(200, {});
        yield* Effect.flip(service.api.me);
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          refresh_token: "RotatedMarker",
        });
        yield* service.api.me;

        yield* service.signOut;

        assert.deepStrictEqual(
          cloud
            .revokeRequests()
            .map(({ body }) => new URLSearchParams(body).get("token")),
          ["RotatedMarker"],
        );
      }),
  );

  it.effect(
    "removes a record of another issuer and sends no revocation for it",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.json(200, {});
        store.held.record = Option.some(recordOf("AnotherMarker", LATER));
        const sent = cloud.requests.length;

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.lengthOf(cloud.requests, sent);
      }),
  );
});

describe("a revocation that the cloud has not confirmed", () => {
  const waitingList = (endSession?: true) =>
    JSON.stringify({
      version: 1,
      revocations: [
        {
          refreshToken: "WaitingMarker",
          issuer: SCRIPTED_CLOUD.issuer,
          ...(endSession ? { endSession } : {}),
        },
      ],
    });
  const waiting = waitingList();
  const parsed = (text: string): unknown => JSON.parse(text);
  const parsedList = (text: string) =>
    (JSON.parse(text) as { readonly revocations: readonly object[] })
      .revocations;
  const END_SESSION = `${SCRIPTED_CLOUD.issuer}/oauth2/end-session`;
  const noticeOf = (state: AccountState) =>
    state._tag === "SignedOut" ? state.notice : state._tag;
  const revokedTokens = (cloud: ReturnType<typeof scriptedCloud>) =>
    cloud
      .revokeRequests()
      .map(({ body }) => new URLSearchParams(body).get("token"));
  const settledAtStart = (service: Account["Service"], notice: SettledNotice) =>
    service.changes.pipe(
      Stream.filter((next) => noticeOf(next) === notice),
      Stream.runHead,
      Effect.map((next) => Option.getOrThrow(next)),
    );
  const nextChange = Effect.fnUntraced(function* (service: Account["Service"]) {
    const subscribed = yield* Deferred.make<void>();
    const next = yield* Effect.forkChild(
      service.changes.pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.drop(1),
        Stream.runHead,
        Effect.map((state) => Option.getOrThrow(state)),
      ),
    );
    yield* Deferred.await(subscribed);
    return next;
  });

  it.effect(
    "waits while the cloud cannot be reached, sends it again at each Try again, and shows the confirmed revocation, then opens the sign-out page of the cloud",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.transport;
        yield* service.signOut;
        const offline = yield* service.state;
        yield* service.retryRevocation;
        const stillOffline = yield* service.state;
        const endedOffline = [...browser.ended];

        cloud.script.revoke = answers.json(200, {});
        yield* service.retryRevocation;
        yield* service.retryRevocation;

        assert.deepStrictEqual([offline, stillOffline].map(noticeOf), [
          "revoke-retry",
          "revoke-retry",
        ]);
        assert.deepStrictEqual(endedOffline, []);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(revokedTokens(cloud), [
          SECRETS.refresh,
          SECRETS.refresh,
          SECRETS.refresh,
        ]);
        assert.deepStrictEqual(browser.ended, [END_SESSION]);
      }),
  );

  it.effect(
    "opens the sign-out page of the cloud at the sign-out when the cloud answers with a failure, and not again when the revocation is confirmed later",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.text(503, SECRETS.body);
        yield* service.signOut;
        const failed = yield* service.state;
        const endedAtSignOut = [...browser.ended];
        const kept = revoking.held.record;

        cloud.script.revoke = answers.json(200, {});
        yield* service.retryRevocation;

        assert.strictEqual(noticeOf(failed), "revoke-retry");
        assert.deepStrictEqual(endedAtSignOut, [END_SESSION]);
        assert.deepStrictEqual(
          Option.map(kept, (text) => parsed(text)),
          Option.some({
            version: 1,
            revocations: [
              { refreshToken: SECRETS.refresh, issuer: SCRIPTED_CLOUD.issuer },
            ],
          }),
        );
        const state = yield* service.state;
        assert.strictEqual(noticeOf(state), "revoked");
        assert.deepStrictEqual(browser.ended, [END_SESSION]);
      }),
  );

  it.effect(
    "keeps the sign-out page of the cloud for a later confirmation when it does not open at the sign-out",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.text(503, SECRETS.body);
        browser.page.refusesEndSession = true;
        yield* service.signOut;
        browser.page.refusesEndSession = false;

        cloud.script.revoke = answers.json(200, {});
        yield* service.retryRevocation;

        const state = yield* service.state;
        assert.strictEqual(noticeOf(state), "revoked");
        assert.deepStrictEqual(browser.ended, [END_SESSION]);
      }),
  );

  it.effect(
    "is sent at the next start, which shows the confirmed revocation",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking } = yield* vaultWith([], {
          revocations: waiting,
          revoke: answers.json(200, {}),
        });

        const state = yield* settledAtStart(service, "revoked");

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(browser.ended, []);
      }),
  );

  it.effect(
    "drops the queued tokens of another cloud line at the start, sends none of them, and shows the confirmed revocation of this line",
    () =>
      Effect.gen(function* () {
        const otherLine = {
          refreshToken: "OtherLineMarker",
          issuer: LATER.issuer,
          endSession: true,
        };
        const { browser, cloud, service, revoking } = yield* vaultWith([], {
          revocations: JSON.stringify({
            version: 1,
            revocations: [otherLine, ...parsedList(waiting)],
          }),
          revoke: answers.json(200, {}),
        });

        const state = yield* settledAtStart(service, "revoked");

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "revoked" }),
        );
        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(browser.ended, []);
      }),
  );

  it.effect(
    "shows no revocation row at the start when only tokens of another cloud line are queued, and drops them",
    () =>
      Effect.gen(function* () {
        const { cloud, service, revoking } = yield* vaultWith([], {
          revocations: JSON.stringify({
            version: 1,
            revocations: [
              { refreshToken: "OtherLineMarker", issuer: LATER.issuer },
            ],
          }),
          revoke: answers.json(200, {}),
        });

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.lengthOf(cloud.requests, 0);
        assert.deepStrictEqual(revoking.held.record, Option.none());
      }),
  );

  it.effect(
    "opens the sign-out page of the cloud when the next start confirms a revocation whose sign-out could not reach the cloud",
    () =>
      Effect.gen(function* () {
        const { browser, service } = yield* vaultWith([], {
          revocations: waitingList(true),
          revoke: answers.json(200, {}),
        });

        yield* settledAtStart(service, "revoked");

        assert.deepStrictEqual(browser.ended, [END_SESSION]);
      }),
  );

  it.effect(
    "opens no sign-out page of the cloud when the revocation of an earlier sign-out is confirmed after a new sign-in has started",
    () =>
      Effect.gen(function* () {
        const answer = yield* gate();
        const { browser, service, revoking } = yield* vaultWith([], {
          revocations: waitingList(true),
          revoke: Effect.andThen(answer.held, answers.json(200, {})),
        });
        yield* answer.reached;
        yield* service.signIn;
        const cleared = yield* Deferred.make<void>();
        revoking.held.cleared = Deferred.succeed(cleared, undefined);

        yield* Deferred.succeed(answer.release, undefined);
        yield* Deferred.await(cleared);

        assert.strictEqual((yield* service.state)._tag, "SigningIn");
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(browser.ended, []);
      }),
  );

  it.effect(
    "stays for the next start or Try again when the start-up send fails at the cloud",
    () =>
      Effect.gen(function* () {
        const answer = yield* gate();
        const { browser, cloud, service, revoking } = yield* vaultWith([], {
          revocations: waitingList(true),
          revoke: Effect.andThen(answer.held, answers.text(500, SECRETS.body)),
        });
        yield* answer.reached;
        const settled = yield* nextChange(service);

        yield* Deferred.succeed(answer.release, undefined);

        const state = yield* Fiber.join(settled);
        assert.strictEqual(noticeOf(state), "revoke-retry");
        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(
          Option.map(revoking.held.record, (text) => parsed(text)),
          Option.some(parsed(waitingList(true))),
        );
        assert.deepStrictEqual(browser.ended, []);
      }),
  );

  it.effect(
    "is dropped at the next start, which shows no revocation row, when the cloud refuses it for good",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking } = yield* vaultWith([], {
          revocations: waitingList(true),
          revoke: answers.json(401, { error: "invalid_client" }),
        });
        yield* settledAtStart(service, "none");
        yield* service.retryRevocation;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(browser.ended, [END_SESSION]);
      }),
  );

  it.effect.each<[string, Scripted, "revoked" | "none"]>([
    ["confirms it", answers.json(200, {}), "revoked"],
    ["does not answer", answers.transport, "none"],
  ])(
    "is sent once, with no later try, when the refresh token cannot be kept for a later try and the cloud %s",
    ([, revoke, notice]) =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = revoke;
        revoking.held.refusesWrites = true;

        yield* service.signOut;
        revoking.held.refusesWrites = false;
        cloud.script.revoke = answers.json(200, {});
        yield* service.retryRevocation;

        const state = yield* service.state;
        assert.deepStrictEqual(state, AccountState.SignedOut({ notice }));
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(revokedTokens(cloud), [SECRETS.refresh]);
        assert.deepStrictEqual(browser.ended, [END_SESSION]);
      }),
  );

  it.effect(
    "shows a new sign-out as waiting when its revocation fails while the start-up revocation of an earlier sign-out is confirmed",
    () =>
      Effect.gen(function* () {
        const earlier = yield* gate();
        const later = yield* gate();
        const { cloud, service, revoking } = yield* vaultWith([], {
          record: STORED,
          revocations: waiting,
          token: granted,
          me: answers.json(200, ME),
          revoke: Effect.andThen(earlier.held, answers.json(200, {})),
        });
        yield* earlier.reached;
        cloud.script.revoke = Effect.andThen(
          later.held,
          answers.text(500, SECRETS.body),
        );

        const leaving = yield* Effect.forkChild(service.signOut, {
          startImmediately: true,
        });
        yield* Deferred.succeed(earlier.release, undefined);
        yield* later.reached;
        yield* Deferred.succeed(later.release, undefined);
        yield* Fiber.join(leaving);

        const state = yield* service.state;
        assert.deepStrictEqual(noticeOf(state), "revoke-retry");
        assert.deepStrictEqual(revokedTokens(cloud), [
          "WaitingMarker",
          SECRETS.refresh,
        ]);
        assert.deepStrictEqual(
          Option.map(revoking.held.record, (text) =>
            (
              JSON.parse(text) as {
                readonly revocations: readonly { refreshToken: string }[];
              }
            ).revocations.map(({ refreshToken }) => refreshToken),
          ),
          Option.some([SECRETS.refresh]),
        );
      }),
  );
});

describe("a sign-in whose record cannot be saved", () => {
  it.effect("ends as failed, with no session and no record", () =>
    Effect.gen(function* () {
      const { cloud, service, store, callback } = yield* vault;
      cloud.script.token = granted;
      cloud.script.me = answers.json(200, ME);
      yield* service.signIn;
      store.held.refusesWrites = true;

      const outcome = yield* service.receiveCallback(callback());

      assert.deepStrictEqual(
        outcome,
        CallbackOutcome.Failed({ reason: "store" }),
      );
      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "failed" }),
      );
      assert.deepStrictEqual(store.held.record, Option.none());
      const error = yield* Effect.flip(service.api.me);
      assert.strictEqual(error._tag, "AccountSignedOut");
      assert.lengthOf(cloud.apiRequests(), 0);
    }),
  );
});

describe("the poll of a sign-in with a code", () => {
  const codeIssued = (expiresIn: number) =>
    answers.json(200, {
      device_code: "DeviceMarker",
      user_code: "ABCD-EFGH",
      verification_uri: `${SCRIPTED_CLOUD.accountOrigin}/device`,
      expires_in: expiresIn,
      interval: 1,
    });
  const pending = answers.json(400, { error: "authorization_pending" });
  const polled = (polls: number[], answer: (now: number) => Scripted) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      polls.push(now);
      return answer(now);
    });

  it.effect.each([
    ["seconds", () => "4"],
    [
      "an HTTP date",
      (now: number) =>
        DateTime.toDateUtc(DateTime.makeUnsafe(now + 4000)).toUTCString(),
    ],
  ] as const)(
    "waits the Retry-After of a 429 in %s, longer than the doubled wait, before the next poll",
    ([, retryAfter]) =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(60);
        cloud.script.token = polled(polls, (now) =>
          polls.length === 1
            ? Effect.succeed({
                status: 429,
                body: "",
                headers: { "retry-after": retryAfter(now) },
              })
            : granted,
        );
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(5));

        assert.deepStrictEqual(polls, [1000, 5000]);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );

  it.effect(
    "doubles the wait after each lost poll and ends at the code deadline",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(10);
        cloud.script.token = polled(polls, () => answers.transport);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(10));

        assert.deepStrictEqual(polls, [1000, 3000, 7000]);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "code-expired" }),
        );
      }),
  );

  it.effect("stops asking the cloud when the sign-in is cancelled", () =>
    Effect.gen(function* () {
      const { cloud, service } = yield* vault;
      const polls: number[] = [];
      cloud.script.device = codeIssued(60);
      cloud.script.token = polled(polls, () => pending);

      yield* service.signInWithCode;
      yield* TestClock.adjust(Duration.seconds(1));
      yield* service.cancelSignIn;
      yield* TestClock.adjust(Duration.seconds(10));

      assert.deepStrictEqual(polls, [1000]);
      const state = yield* service.state;
      assert.deepStrictEqual(state, AccountState.SignedOut({ notice: "none" }));
    }),
  );

  it.effect(
    "signs out with the reason that the code expired when nobody answers it in time",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(3);
        cloud.script.token = polled(polls, () => pending);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(3));

        assert.deepStrictEqual(polls, [1000, 2000]);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "code-expired" }),
        );
      }),
  );
});
