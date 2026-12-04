import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
} from "effect";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { CLIENT_VERSION_HEADER } from "@zotlit/cloud-contract";

import { Account, layerAccount } from "./account.ts";
import type { PendingRoute } from "./ports.ts";
import { TokenStore } from "./ports.ts";
import { AccountRead, AccountState, CallbackOutcome } from "./state.ts";
import { layerMemoryTokenStore } from "./token-store.ts";

import { memoryPendingStore, recordingBrowser } from "#__fixtures__/ports.ts";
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
  plan: "none",
  interval: null,
  periodEnd: null,
  ending: false,
};
const TOKENS = {
  access_token: SECRETS.access,
  refresh_token: SECRETS.refresh,
  token_type: "Bearer",
  expires_in: 900,
};
const granted = answers.json(200, TOKENS);
const rejected = answers.json(400, { error: "invalid_grant" });

const vaultWith = Effect.fnUntraced(function* (
  routes: readonly PendingRoute[] = [],
) {
  const cloud = scriptedCloud();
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
      Layer.provideMerge(layerMemoryTokenStore),
      Layer.provide([
        pending.layer,
        browser.layer,
        Layer.succeed(HttpClient.HttpClient, cloud.client),
      ]),
    ),
  );
  const service = Context.get(context, Account);
  const tokenStore = Context.get(context, TokenStore);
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
    tokenStore,
    callback,
    signedIn,
  };
});
const vault = Effect.suspend(() => vaultWith());

const accessExpires = TestClock.adjust(Duration.minutes(16));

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
        const { cloud, service, tokenStore, signedIn } = yield* vault;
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
        const kept = yield* tokenStore.read;
        assert.deepStrictEqual(kept, Option.none());
        const sent = cloud.requests.length;
        const next = yield* Effect.flip(service.api.me);
        assert.strictEqual(next._tag, "AccountSignedOut");
        assert.lengthOf(cloud.requests, sent);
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
      const { cloud, service, tokenStore, callback } = yield* vault;
      cloud.script.token = answer;
      cloud.script.me = answers.json(200, ME);
      yield* service.signIn;
      const outcome = yield* service.receiveCallback(callback());
      const state = yield* service.state;
      const kept = yield* tokenStore.read;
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
        const { cloud, service, tokenStore, signedIn } = yield* vault;
        yield* signedIn;
        const before = yield* tokenStore.read;
        yield* accessExpires;
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          access_token: "another access token",
          refresh_token: undefined,
        });

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountRefreshUnsettled");
        const after = yield* tokenStore.read;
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
        const { cloud, service, tokenStore, callback } = yield* vault;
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

        assert.deepStrictEqual(outcome, CallbackOutcome.Cancelled());
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none" }),
        );
        const kept = yield* tokenStore.read;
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
        yield* Fiber.join(completion);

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
      assert.strictEqual(pending.verifiers.size, 0);
      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "failed" }),
      );
    }),
  );

  it.effect(
    "of this vault are all removed at start-up, where no sign-in of it can be alive, and the records of other vaults stay",
    () =>
      Effect.gen(function* () {
        const route = (state: string, vaultId: string, expires: number) => ({
          state,
          vaultId,
          expires,
        });
        const { cloud, pending, service } = yield* vaultWith([
          route("expired-here", VAULT, 0),
          route("live-here", VAULT, 60_000),
          route("live-there", "vault-b", 60_000),
        ]);
        cloud.script.token = granted;

        const outcome = yield* service.receiveCallback({
          state: "live-here",
          code: SECRETS.code,
          iss: SCRIPTED_CLOUD.issuer,
        });

        assert.deepStrictEqual([...pending.routes.keys()], ["live-there"]);
        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        assert.lengthOf(cloud.requests, 0);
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
