import { assert, describe, it } from "@effect/vitest";
import { Clock, Context, DateTime, Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { OAUTH_REDIRECT_URI } from "@zotlit/cloud-contract";
import { completeSignIn, startCloud } from "@zotlit/cloud-testing";

import { Account, layerAccount } from "./account.ts";
import { authCallbackAction } from "./callback-action.ts";
import { cloudConfig } from "./cloud.ts";
import { AccountRead, AccountState, CallbackOutcome } from "./state.ts";
import { layerMemoryTokenStore } from "./token-store.ts";

import { transportOver } from "#__fixtures__/fetch-cloud.ts";
import { memoryPendingStore, recordingBrowser } from "#__fixtures__/ports.ts";

const PASSWORD = "a long test password";
const ADA = { email: "ada@example.edu", name: "Ada", password: PASSWORD };
const PRO = {
  plan: "pro",
  interval: "year",
  periodEnd: DateTime.toDateUtc(DateTime.makeUnsafe("2099-01-01T00:00:00Z")),
  ending: false,
} as const;
const VAULT = "vault-a";

const cloudStandIn = Effect.acquireRelease(
  Effect.promise(() => startCloud()),
  (cloud) => Effect.promise(() => cloud.stop()),
);

const signedInVault = Effect.gen(function* () {
  const cloud = yield* cloudStandIn;
  const account = yield* Effect.promise(() =>
    cloud.createAccount({ ...ADA, ...PRO }),
  );
  const requests: string[] = [];
  const send: typeof fetch = (input, init) => {
    requests.push(
      new URL(input instanceof Request ? input.url : input).pathname,
    );
    return fetch(input, init);
  };
  const pending = memoryPendingStore();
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
        layerMemoryTokenStore,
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
      return Object.fromEntries(callback.searchParams);
    });
  const tokenRequests = () =>
    requests.filter((path) => path.endsWith("/oauth2/token")).length;
  return { cloud, account, pending, browser, service, answer, tokenRequests };
});

describe("the account core against the cloud stand-in", () => {
  it("names the action of the redirect URI that the cloud accepts", () => {
    assert.strictEqual(`obsidian://${authCallbackAction}`, OAUTH_REDIRECT_URI);
  });

  it.live("signs in through the browser and shows the account and plan", () =>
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
            me: { account, ...PRO },
            failure: "none",
          }),
        }),
      );
      assert.strictEqual(tokenRequests(), 1);
      assert.strictEqual(pending.routes.size, 0);
      assert.strictEqual(pending.verifiers.size, 0);
    }),
  );

  it.live("shows a changed plan after a new read", () =>
    Effect.gen(function* () {
      const { cloud, account, service, answer } = yield* signedInVault;
      yield* service.signIn;
      yield* Effect.flatMap(answer(), (params) =>
        service.receiveCallback(params),
      );

      cloud.setPlan(account.id, {
        plan: "sync",
        interval: "month",
        periodEnd: PRO.periodEnd,
        ending: true,
      });
      yield* service.reload;

      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedIn({
          account: AccountRead.Read({
            me: {
              account,
              plan: "sync",
              interval: "month",
              periodEnd: PRO.periodEnd,
              ending: true,
            },
            failure: "none",
          }),
        }),
      );
    }),
  );

  it.live("gives the cancelled state when the researcher refuses consent", () =>
    Effect.gen(function* () {
      const { service, answer, tokenRequests, pending } = yield* signedInVault;
      yield* service.signIn;

      const params = yield* answer(false);
      const outcome = yield* service.receiveCallback(params);

      assert.strictEqual(params.error, "access_denied");
      assert.deepStrictEqual(outcome, CallbackOutcome.Cancelled());
      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "cancelled" }),
      );
      assert.strictEqual(tokenRequests(), 0);
      assert.strictEqual(pending.routes.size, 0);
      assert.strictEqual(pending.verifiers.size, 0);
    }),
  );

  it.live(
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

  it.live(
    "keeps the account and sends no second token request when a callback comes again",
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
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        const kept = yield* service.state;
        assert.deepStrictEqual(kept, signedIn);
        assert.strictEqual(tokenRequests(), 1);
      }),
  );

  it.live(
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
          code: "a-code",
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

  it.live(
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

  it.effect("refuses a callback that arrives after the sign-in expired", () =>
    Effect.gen(function* () {
      const { service, answer, pending, tokenRequests } = yield* signedInVault;
      yield* service.signIn;
      const params = yield* answer();

      yield* TestClock.adjust(Duration.minutes(11));
      const outcome = yield* service.receiveCallback(params);

      assert.deepStrictEqual(
        outcome,
        CallbackOutcome.Failed({ reason: "expired" }),
      );
      const state = yield* service.state;
      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "failed" }),
      );
      assert.strictEqual(pending.routes.size, 0);
      assert.strictEqual(tokenRequests(), 0);
    }),
  );

  it.live("returns to the signed-out state when the sign-in is cancelled", () =>
    Effect.gen(function* () {
      const { service, answer, pending } = yield* signedInVault;
      yield* service.signIn;
      const params = yield* answer();

      yield* service.cancelSignIn;

      const state = yield* service.state;
      assert.deepStrictEqual(state, AccountState.SignedOut({ notice: "none" }));
      assert.strictEqual(pending.routes.size, 0);
      const late = yield* service.receiveCallback(params);
      assert.deepStrictEqual(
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

        yield* TestClock.adjust(Duration.minutes(16));
        const me = yield* service.api.me;

        assert.deepStrictEqual(me, { account, ...PRO });
        assert.strictEqual(tokenRequests(), 2);
      }),
  );
});
