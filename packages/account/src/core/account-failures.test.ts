import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
import { assert, describe, it } from "@effect/vitest";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
  Result,
  Stream,
} from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import {
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
} from "@zotlit/cloud-contract";
import {
  ClientUpdateRequired,
  CLIENT_VERSION_HEADER,
  Unauthorized,
} from "@zotlit/cloud-contract";
import { AccountId, AttachmentKey } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import { PDF_RECORD_VERSION } from "@zotlit/cloud-testing/fake";
import type { CloudConfig } from "@zotlit/device-grant/cloud.ts";
import { cloudConfig } from "@zotlit/device-grant/cloud.ts";
import { REQUEST_DEADLINE } from "@zotlit/device-grant/transport.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { Account, layerAccount } from "./account.ts";
import type { PendingRoute } from "./ports.ts";
import { Online } from "./ports.ts";
import type { SessionEnd } from "./session-record.ts";
import {
  AccountRead,
  AccountRefreshUnsettled,
  AccountState,
  CallbackOutcome,
  Via,
  Warning,
} from "./state.ts";

import { fetchCloud } from "#__fixtures__/fetch-cloud.ts";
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
import { accountRows, identityText, planText } from "#obsidian/page-model.ts";
import {
  attemptEndNotice,
  callbackNotice,
  closesDialog,
  signInView,
  startEndNotice,
  retryTimeText,
} from "#obsidian/sign-in-model.ts";

const VAULT = "vault-a";
const SECRETS = {
  code: "CodeMarker",
  access: "AccessMarker",
  refresh: "RefreshMarker",
  body: "BodyMarker",
};
const ME: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: null,
  storage: null,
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
const markedRecordOf = (refreshToken: string, firstSentAt: number) =>
  JSON.stringify({
    version: 1,
    refreshToken,
    issuer: SCRIPTED_CLOUD.issuer,
    unsettled: { firstSentAt },
  });
const endRecordOf = (ended: SessionEnd) =>
  JSON.stringify({ version: 1, ended });
const pagesOf = (urls: readonly string[]) =>
  urls.map((url) => url.split("?")[0]);

interface VaultStart {
  readonly config?: CloudConfig;
  readonly online?: boolean;
  readonly record?: string;
  readonly revocations?: string;
  readonly revoke?: Scripted;
  readonly discovery?: Scripted;
  readonly token?: Scripted;
  readonly me?: Scripted;
}

const vaultWith = Effect.fnUntraced(function* (
  routes: readonly PendingRoute[] = [],
  {
    config,
    online = true,
    record,
    revocations,
    revoke,
    discovery,
    token,
    me,
  }: VaultStart = {},
) {
  const cloud = scriptedCloud();
  if (discovery) cloud.script.discovery = discovery;
  if (token) cloud.script.token = token;
  if (revoke) cloud.script.revoke = revoke;
  if (me) cloud.script.me = me;
  const store = memoryTokenStore(record);
  const revoking = memoryRevocationStore(revocations);
  const pending = memoryPendingStore();
  for (const route of routes) pending.routes.set(route.state, route);
  const browser = recordingBrowser();
  const origins = { now: config ?? SCRIPTED_CLOUD };
  const network = { online };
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
        Layer.succeed(
          Online,
          Effect.sync(() => network.online),
        ),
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
      code: Redacted.make(SECRETS.code),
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
    network,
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
          AccountState.SignedOut({
            notice: "none",
            end: "endedByServer",
            revocationPending: false,
          }),
        );
        const kept = store.held.record;
        assert.deepStrictEqual(kept, Option.some(endRecordOf("endedByServer")));
        const sent = cloud.requests.length;
        const next = yield* Effect.flip(service.api.me);
        assert.strictEqual(next._tag, "AccountSignedOut");
        assert.lengthOf(cloud.requests, sent);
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
    "shares one refresh between overlapping account reads after expiry",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        const before = cloud.tokenRequests().length;
        const refresh = yield* gate();
        cloud.script.token = Effect.andThen(refresh.held, granted);

        const first = yield* Effect.forkChild(service.api.me);
        yield* refresh.reached;
        const second = yield* Effect.forkChild(service.api.me, {
          startImmediately: true,
        });
        yield* Deferred.succeed(refresh.release, undefined);

        const reads = yield* Fiber.joinAll([first, second]);
        assert.deepStrictEqual(
          reads.map((me) => me.email),
          [ME.email, ME.email],
        );
        assert.lengthOf(cloud.tokenRequests(), before + 1);
      }),
  );

  it.effect(
    "fails the call whose refresh answer is lost, and the call that waits behind it sends the same refresh token again and succeeds",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        const lost = yield* Deferred.make<void>();
        cloud.script.token = Effect.andThen(
          Deferred.await(lost),
          answers.transport,
        );
        const before = cloud.tokenRequests().length;

        const first = yield* Effect.forkChild(Effect.flip(service.api.me));
        const second = yield* Effect.forkChild(service.api.me);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          refresh_token: "RotatedMarker",
        });
        yield* Deferred.succeed(lost, undefined);
        const error = yield* Fiber.join(first);
        const me = yield* Fiber.join(second);

        assert.strictEqual(error._tag, "AccountRefreshUnsettled");
        assert.strictEqual(me.email, ME.email);
        assert.deepStrictEqual(
          cloud
            .tokenRequests()
            .slice(before)
            .map(({ body }) => new URLSearchParams(body).get("refresh_token")),
          [SECRETS.refresh, SECRETS.refresh],
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );
});

const inTurn = (...scripted: readonly Scripted[]): Scripted => {
  const left = [...scripted];
  return Effect.suspend(() => left.shift() ?? left.at(-1) ?? answers.transport);
};
const refusedWith = (status: number, body: unknown, retryAfter?: string) =>
  Effect.succeed({
    status,
    body: JSON.stringify(body),
    ...(retryAfter === undefined
      ? {}
      : { headers: { "retry-after": retryAfter } }),
  }) satisfies Scripted;
const unauthorized = answers.problem(Unauthorized, Unauthorized.make({}));
const meOf = (url: string) => new URL(url).pathname === "/v1/account";

const unknownProblem = (
  status: number,
  headers: Readonly<Record<string, string>> = {},
) =>
  Effect.succeed({
    status,
    body: JSON.stringify({
      type: "https://zotlit.com/problems/later_code",
      status,
      title: SECRETS.body,
      code: Redacted.make("later_code"),
    }),
    headers: { "content-type": "application/problem+json", ...headers },
  }) satisfies Scripted;

describe("a read that the cloud refuses", () => {
  it.effect.each([
    ["a 401", unauthorized],
    ["a 401 with a code that this version does not know", unknownProblem(401)],
  ] as const)(
    "Tokens-design: answers %s with one forced refresh and one more read, which shows the account",
    ([, refusal]) =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const sent = cloud.requests.length;
        cloud.script.me = inTurn(refusal, answers.json(200, ME));
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          refresh_token: "RotatedMarker",
        });

        yield* service.reload;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning: Warning.None() }),
          }),
        );
        assert.deepStrictEqual(
          cloud.requests.slice(sent).map(({ url }) => new URL(url).pathname),
          [
            "/v1/account",
            "/api/auth/.well-known/openid-configuration",
            "/api/auth/oauth2/token",
            "/v1/account",
          ],
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
      }),
  );

  it.effect(
    "Tokens-neg-single401: keeps the session after one stray 401, and a later 401 starts a new forced refresh",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = inTurn(
          unauthorized,
          answers.json(200, ME),
          unauthorized,
          answers.json(200, ME),
        );

        yield* service.reload;
        yield* service.reload;

        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
        assert.lengthOf(cloud.tokenRequests(), 3);
      }),
  );

  it.effect(
    "Tokens-design: signs the vault out by the server with the neutral text and removes the record when the read after the forced refresh gets a 401 again",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const sent = cloud.requests.length;
        cloud.script.me = unauthorized;

        yield* service.reload;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "none",
            end: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(endRecordOf("endedByServer")),
        );
        assert.deepStrictEqual(
          cloud.requests.slice(sent).map(({ url }) => new URL(url).pathname),
          [
            "/v1/account",
            "/api/auth/.well-known/openid-configuration",
            "/api/auth/oauth2/token",
            "/v1/account",
            "/api/auth/.well-known/openid-configuration",
          ],
        );
        const error = yield* Effect.flip(service.api.me);
        assert.strictEqual(error._tag, "AccountSignedOut");
        assert.lengthOf(cloud.requests, sent + 5);
      }),
  );

  it.effect(
    "shows no signed-in notice for a callback whose first read signs the vault out by the server",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vault;
        cloud.script.token = inTurn(granted, rejected);
        cloud.script.me = unauthorized;
        yield* service.signIn;

        const outcome = yield* service.receiveCallback(callback());
        const state = yield* service.state;

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "none",
            end: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.isUndefined(callbackNotice(outcome, state));
      }),
  );

  it.effect(
    "Tokens-neg-asis401: signs the vault out by the server when the forced refresh gets invalid_grant, with no could-not-load warning",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = unauthorized;
        cloud.script.token = rejected;
        const first = yield* Deferred.make<void>();
        const seen = yield* Effect.forkChild(
          service.changes.pipe(
            Stream.tap(() => Deferred.succeed(first, undefined)),
            Stream.takeUntil((state) => state._tag === "SignedOut"),
            Stream.runCollect,
          ),
        );
        yield* Deferred.await(first);

        yield* service.reload;
        const states = yield* Fiber.join(seen);

        assert.deepStrictEqual(
          states.at(-1),
          AccountState.SignedOut({
            notice: "none",
            end: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.isFalse(
          states.some(
            (state) =>
              state._tag === "SignedIn" &&
              state.account._tag !== "Loading" &&
              state.account.warning._tag === "Other",
          ),
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(endRecordOf("endedByServer")),
        );
        assert.lengthOf(
          cloud.requests.filter(({ url }) => meOf(url)),
          2,
        );
      }),
  );

  it.effect(
    "keeps the session and the last account after a 429, shows the time of its Retry-After, and keeps Check again off until then",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const kept = store.held.record;
        cloud.script.me = refusedWith(429, { code: "TOO_MANY_REQUESTS" }, "30");
        const now = yield* Clock.currentTimeMillis;

        yield* service.reload;

        const refused = yield* service.state;
        const warning = Warning.TooMany({
          retryAt: now + 30_000,
          wait: "running",
        });
        assert.deepStrictEqual(
          refused,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning }),
          }),
        );
        assert.deepStrictEqual(store.held.record, kept);
        const sent = cloud.requests.length;
        yield* service.reload;
        yield* TestClock.adjust(Duration.seconds(29));
        yield* service.reload;
        assert.lengthOf(cloud.requests, sent);

        yield* TestClock.adjust(Duration.seconds(1));
        cloud.script.me = answers.json(200, ME);
        yield* service.reload;

        assert.lengthOf(cloud.requests, sent + 1);
        const read = yield* service.state;
        assert.strictEqual(
          read._tag === "SignedIn" && read.account._tag,
          "Read",
        );
      }),
  );

  it.effect(
    "keeps the last read while Check again loads with the loading line alone, and shows the name and the plan beside the time of a 429 after it",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        const { reached, release, held } = yield* gate();
        cloud.script.me = Effect.andThen(
          held,
          refusedWith(429, { code: "TOO_MANY_REQUESTS" }, "30"),
        );
        const now = yield* Clock.currentTimeMillis;

        const checking = yield* Effect.forkChild(service.reload);
        yield* reached;
        const loading = yield* service.state;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(checking);
        const refused = yield* service.state;

        assert.deepStrictEqual(
          loading,
          AccountState.SignedIn({
            account: AccountRead.Loading({ last: Option.some(ME) }),
          }),
        );
        assert.deepStrictEqual(
          accountRows(loading)
            .slice(0, 1)
            .map(({ desc, plan, status, warning }) => ({
              desc,
              plan,
              status,
              warning,
            })),
          [
            {
              desc: m.settings_account_loading_desc(),
              plan: undefined,
              status: undefined,
              warning: undefined,
            },
          ],
        );
        const retryAt = now + 30_000;
        assert.deepStrictEqual(
          refused,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: ME,
              warning: Warning.TooMany({ retryAt, wait: "running" }),
            }),
          }),
        );
        const [row] = accountRows(refused);
        assert.strictEqual(row?.desc, identityText(ME));
        assert.strictEqual(row?.plan, planText(ME));
        assert.include(row?.warning, retryTimeText(retryAt));
      }),
  );

  it.effect(
    "waits one minute after a refusal that names no time to try again",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = refusedWith(503, {});
        const now = yield* Clock.currentTimeMillis;

        yield* service.reload;

        const shown = yield* service.state;

        assert.deepStrictEqual(
          shown,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: ME,
              warning: Warning.Unavailable({
                retryAt: now + 60_000,
                wait: "running",
              }),
            }),
          }),
        );
      }),
  );

  it.effect(
    "asks for an update with Check again off when the cloud needs a later version",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = answers.problem(
          ClientUpdateRequired,
          ClientUpdateRequired.make({ minimum_version: "9.0.0" }),
        );

        yield* service.reload;
        const sent = cloud.requests.length;
        yield* service.reload;

        const shown = yield* service.state;

        assert.deepStrictEqual(
          shown,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: ME,
              warning: Warning.UpdateRequired(),
            }),
          }),
        );
        assert.lengthOf(cloud.requests, sent);
      }),
  );

  it.effect(
    "asks for an update with Check again off when a 426 has a code that this version does not know",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = unknownProblem(426);

        yield* service.reload;

        const shown = yield* service.state;
        assert.deepStrictEqual(
          shown,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: ME,
              warning: Warning.UpdateRequired(),
            }),
          }),
        );
        assert.strictEqual(
          accountRows(shown)[0]?.warning,
          m.settings_account_update_required(),
        );
      }),
  );

  it.effect(
    "shows the Request-Id of a server failure in the warning of the account",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = unknownProblem(500, { "request-id": "req_abc123" });

        yield* service.reload;

        const shown = yield* service.state;
        assert.deepStrictEqual(
          shown,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: ME,
              warning: Warning.ServerFailed({ requestId: "req_abc123" }),
            }),
          }),
        );
        assert.include(accountRows(shown)[0]?.warning, "req_abc123");
      }),
  );

  it.effect(
    "keeps the session with no unsettled mark when the refresh gets a 429, so a sign-out revokes the refresh token",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const kept = store.held.record;
        yield* accessExpires;
        cloud.script.token = refusedWith(
          429,
          { code: "TOO_MANY_REQUESTS" },
          "20",
        );
        const now = yield* Clock.currentTimeMillis;

        yield* service.reload;

        const retryAt = now + 20_000;
        const shown = yield* service.state;
        assert.deepStrictEqual(
          shown,
          AccountState.SignedIn({
            account: AccountRead.Read({
              me: ME,
              warning: Warning.TooMany({ retryAt, wait: "running" }),
            }),
          }),
        );
        assert.deepStrictEqual(store.held.record, kept);
        cloud.script.revoke = answers.text(200, "");
        yield* service.signOut;
        assert.deepStrictEqual(
          cloud
            .revokeRequests()
            .map(({ body }) => new URLSearchParams(body).get("token")),
          [SECRETS.refresh],
        );
      }),
  );
});

describe("an upload of the text of a PDF", () => {
  it.effect(
    "is sent again with a new access token when ZotLit Cloud refuses the first one",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.token = answers.json(200, {
          ...TOKENS,
          access_token: "AccessMarker2",
        });
        const md5 = "0123456789abcdef0123456789abcdef";
        cloud.script.me = Effect.suspend(() =>
          cloud.apiRequests().at(-1)?.headers["authorization"] ===
          `Bearer ${SECRETS.access}`
            ? unauthorized
            : answers.json(200, { object: "pdf_text_record", id: md5 }),
        );

        const kept = yield* service.api.pdfText.upload({
          sync_id: "sync",
          record_version: PDF_RECORD_VERSION,
          md5,
          page_count: 1,
          text_pages: 1,
          attachments: [
            {
              library: { type: "user", id: 4242 },
              key: AttachmentKey.make("ABCD2345"),
            },
          ],
          parts: [new Uint8Array([1, 2, 3])],
        });

        assert.strictEqual(kept.id, md5);
        const [first, second] = cloud.apiRequests().slice(-2);
        assert.include(first?.body, "AQID");
        assert.strictEqual(second?.body, first?.body);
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
    ["another token type", { ...TOKENS, token_type: "mac" }],
    ["a lifetime of zero", { ...TOKENS, expires_in: 0 }],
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
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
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
        const sentAt = yield* Clock.currentTimeMillis;

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountRefreshUnsettled");
        const after = store.held.record;
        assert.isTrue(Option.isSome(before));
        assert.deepStrictEqual(
          after,
          Option.some(markedRecordOf(SECRETS.refresh, sentAt)),
        );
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
          AccountState.SignedOut({
            notice: "cancelled",
            revocationPending: false,
          }),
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
          AccountState.SignedOut({
            notice: "cancelled",
            revocationPending: false,
          }),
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
        assert.strictEqual(me.email, ME.email);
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

describe("two callbacks of one sign-in attempt", () => {
  it.effect(
    "answers the second callback as used while the first exchanges the code, and sends the code once",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vault;
        const exchange = yield* gate();
        cloud.script.token = Effect.andThen(exchange.held, granted);
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;
        const params = callback();

        const first = yield* Effect.forkChild(service.receiveCallback(params));
        yield* exchange.reached;
        const second = yield* service.receiveCallback(params);
        yield* Deferred.succeed(exchange.release, undefined);
        const outcome = yield* Fiber.join(first);

        assert.deepStrictEqual(
          second,
          CallbackOutcome.Failed({ reason: "used" }),
        );
        assert.deepStrictEqual(outcome, CallbackOutcome.SignedIn());
        assert.lengthOf(cloud.tokenRequests(), 1);
      }),
  );
});

describe("the browser page of a sign-in attempt", () => {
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
        assert.deepStrictEqual(browser.closes, ["returned-by-link"]);
      }),
  );

  it.effect(
    "sends no close at the unload of the plugin when the callback of the attempt was consumed",
    () =>
      Effect.gen(function* () {
        const browser = yield* Effect.scoped(
          Effect.gen(function* () {
            const started = yield* vault;
            yield* started.signedIn;
            return started.browser;
          }),
        );

        assert.deepStrictEqual(browser.calls, ["open", "close"]);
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
        assert.deepStrictEqual(browser.closes, [
          "returned-by-link",
          "returned-by-link",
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
        assert.deepStrictEqual(browser.closes, ["ended-in-plugin"]);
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
          outcomes.map((outcome) =>
            outcome._tag === "Failed" ? outcome.reason : outcome._tag,
          ),
          ["Withdrawn", "unknown-state", "other-vault", "issuer"],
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
      assert.deepStrictEqual(browser.closes, ["ended-in-plugin"]);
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
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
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

  it.effect(
    "opens the same authorization page again at Continue, and ends the attempt as failed when that page does not open",
    () =>
      Effect.gen(function* () {
        const { browser, pending, service } = yield* vault;
        yield* service.signIn;
        const first = browser.opened[0];

        yield* service.continueSignIn;
        const waiting = yield* service.state;
        browser.page.refusesOpen = true;
        yield* service.continueSignIn;
        const ended = yield* service.state;

        assert.deepStrictEqual(browser.opened, [first, first]);
        assert.strictEqual(waiting._tag, "SigningIn");
        assert.deepStrictEqual(
          ended,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.strictEqual(pending.routes.size, 0);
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
    "ends the sign-in as failed, with no request, when the account address is plain HTTP on another computer",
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
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.notDeepEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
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
              url: `${SCRIPTED_CLOUD.apiOrigin}/v1/account`,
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
    code: Redacted.make(SECRETS.code),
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
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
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
        AccountState.SignedOut({ notice: "failed", revocationPending: false }),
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
          AccountState.SignedIn({
            account: AccountRead.Loading({ last: Option.none() }),
          }),
        );
        assert.strictEqual(
          after._tag === "SignedIn" && after.account._tag,
          "Read",
        );
      }),
  );

  it.effect(
    "shows the account of the current sign-in when a read for an ended sign-in answers last",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback, signedIn } = yield* vault;
        yield* signedIn;
        const late = yield* gate();
        cloud.script.me = Effect.andThen(late.held, answers.json(200, ME));
        const reading = yield* Effect.forkChild(service.reload);
        yield* late.reached;
        cloud.script.revoke = answers.json(200, {});
        yield* service.signOut;
        const grace = {
          ...ME,
          email: "grace@example.edu",
          name: "Grace",
        };
        cloud.script.me = answers.json(200, grace);
        yield* service.signIn;
        yield* service.receiveCallback(callback());

        yield* Deferred.succeed(late.release, undefined);
        yield* Fiber.join(reading);

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: grace, warning: Warning.None() }),
          }),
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
      assert.strictEqual(me.email, ME.email);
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
            `${SCRIPTED_CLOUD.apiOrigin}/v1/account`,
            `${SCRIPTED_CLOUD.issuer}/.well-known/openid-configuration`,
            `${SCRIPTED_CLOUD.issuer}/oauth2/token`,
            `${SCRIPTED_CLOUD.apiOrigin}/v1/account`,
            `${SCRIPTED_CLOUD.issuer}/.well-known/openid-configuration`,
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
            .filter((url) => url.endsWith("/v1/account")),
          [
            `${SCRIPTED_CLOUD.apiOrigin}/v1/account`,
            `${SCRIPTED_CLOUD.apiOrigin}/v1/account`,
          ],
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
          AccountState.SignedIn({
            account: AccountRead.Loading({ last: Option.none() }),
          }),
        );
        assert.strictEqual(
          state._tag === "SignedIn" && state.account._tag,
          "Read",
        );
        assert.deepStrictEqual(
          cloud.requests.map(({ url }) => url),
          [
            `${SCRIPTED_CLOUD.issuer}/.well-known/openid-configuration`,
            `${SCRIPTED_CLOUD.issuer}/oauth2/token`,
            `${SCRIPTED_CLOUD.apiOrigin}/v1/account`,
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
            account: AccountRead.Unread({ warning: Warning.Connection() }),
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

  it.effect.each<[string, object, SessionEnd]>([
    ["a reuse", { sign_in_end: "reuse" }, "endedByReuse"],
    [
      "a sign-out on the account page",
      { sign_in_end: "signed-out" },
      "endedBySignOut",
    ],
    ["a new password", { sign_in_end: "password" }, "endedByPassword"],
    [
      "a reason that this build does not know",
      { sign_in_end: "later" },
      "endedByServer",
    ],
  ])(
    "signs out with %s that the cloud gives, tells it once, and keeps it over a restart that sends nothing",
    ([, reason, end]) =>
      Effect.gen(function* () {
        const ended = AccountState.SignedOut({
          notice: "none",
          end,
          revocationPending: false,
        });
        const { cloud, service, store, settled } = yield* restartedVault({
          token: answers.json(400, { error: "invalid_grant", ...reason }),
        });

        const state = yield* settled;
        assert.deepStrictEqual(state, ended);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(endRecordOf(end)),
        );
        assert.lengthOf(cloud.tokenRequests(), 1);
        const told = yield* service.nextSessionEnd;
        assert.strictEqual(told, end);

        const next = yield* restartedVault({ record: endRecordOf(end) });
        const restarted = yield* next.service.state;
        assert.deepStrictEqual(restarted, ended);
        const toldAgain = yield* Effect.forkChild(next.service.nextSessionEnd);
        yield* TestClock.adjust(Duration.minutes(1));
        assert.isUndefined(toldAgain.pollUnsafe());
        assert.lengthOf(next.cloud.requests, 0);
      }),
  );

  it.effect.each<[string, VaultStart, Warning, string?]>([
    [
      "the read does not reach the cloud",
      { me: answers.transport },
      Warning.Connection(),
    ],
    [
      "the read fails at the cloud",
      { me: answers.text(500, SECRETS.body) },
      Warning.ServerFailed({ requestId: undefined }),
    ],
    [
      "the refresh fails at the cloud",
      { token: answers.text(500, SECRETS.body) },
      Warning.Other(),
      markedRecordOf(SECRETS.refresh, 0),
    ],
  ])(
    "keeps the record and shows the account as unread when %s",
    ([, start, warning, record = STORED]) =>
      Effect.gen(function* () {
        const { store, settled } = yield* restartedVault(start);

        const state = yield* settled;

        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({ account: AccountRead.Unread({ warning }) }),
        );
        assert.deepStrictEqual(store.held.record, Option.some(record));
      }),
  );

  it.effect.each([
    ["text that is no record", "not a record"],
    [
      "a record of another version",
      STORED.replace('"version":1', '"version":2'),
    ],
    ["a record with no refresh token", recordOf("")],
    ["a record of another issuer", recordOf(SECRETS.refresh, LATER)],
  ])("starts signed out, with no request, and removes %s", ([, record]) =>
    Effect.gen(function* () {
      const { cloud, service, store } = yield* restartedVault({ record });

      const state = yield* service.state;
      yield* Effect.yieldNow;

      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "none", revocationPending: false }),
      );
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
        const sent = cloud.tokenRequests().length;

        const error = yield* Effect.flip(service.api.me);

        assert.strictEqual(error._tag, "AccountSignedOut");
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "none",
            end: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.lengthOf(cloud.tokenRequests(), sent);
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
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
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
    "leaves the vault signed out, with no record, and keeps the refresh token and the pending line for a later try when the revocation endpoint %s",
    ([, revoke]) =>
      Effect.gen(function* () {
        const { cloud, service, store, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = revoke;

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: true }),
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
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 1);
      }),
  );

  it.effect(
    "keeps no refresh token and opens the sign-out page of the cloud when the revocation endpoint refuses the client, because a second try gets the same answer",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.json(401, { error: "invalid_client" });

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 1);
        assert.deepStrictEqual(pagesOf(browser.ended), [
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
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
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

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 0);
        assert.deepStrictEqual(pagesOf(browser.ended), [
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
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.lengthOf(cloud.requests, sent);
      }),
  );
});

describe("a revocation that the cloud has not confirmed", () => {
  const waiting = JSON.stringify({
    version: 1,
    revocations: [
      { refreshToken: "WaitingMarker", issuer: SCRIPTED_CLOUD.issuer },
    ],
  });
  const parsed = (text: string): unknown => JSON.parse(text);
  const parsedList = (text: string) =>
    (JSON.parse(text) as { readonly revocations: readonly object[] })
      .revocations;
  const END_SESSION = `${SCRIPTED_CLOUD.issuer}/oauth2/end-session`;
  const revokedTokens = (cloud: ReturnType<typeof scriptedCloud>) =>
    cloud
      .revokeRequests()
      .map(({ body }) => new URLSearchParams(body).get("token"));
  const pendingEnds = (service: Account["Service"]) =>
    service.changes.pipe(
      Stream.filter(
        (state) => !(state._tag === "SignedOut" && state.revocationPending),
      ),
      Stream.runHead,
      Effect.map((state) => Option.getOrThrow(state)),
    );
  const settledAtStart = Effect.fnUntraced(function* (
    start: VaultStart & { readonly revoke: Scripted },
  ) {
    const answer = yield* gate();
    const started = yield* vaultWith([], {
      ...start,
      revoke: Effect.andThen(answer.held, start.revoke),
    });
    yield* answer.reached;
    const stored = yield* Deferred.make<void>();
    started.revoking.held.changed = Deferred.succeed(stored, undefined);
    yield* Deferred.succeed(answer.release, undefined);
    yield* Deferred.await(stored);
    return started;
  });

  it.effect(
    "opens the sign-out page of the cloud at a sign-out that cannot reach the cloud, and is sent again at the next start, which confirms it and opens no page",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.revoke = answers.transport;
        yield* service.signOut;
        const offline = yield* service.state;

        const next = yield* settledAtStart({
          revocations: Option.getOrThrow(revoking.held.record),
          revoke: answers.json(200, {}),
        });
        const state = yield* pendingEnds(next.service);

        assert.deepStrictEqual(
          offline,
          AccountState.SignedOut({ notice: "none", revocationPending: true }),
        );
        assert.deepStrictEqual(pagesOf(browser.ended), [END_SESSION]);
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(next.revoking.held.record, Option.none());
        assert.deepStrictEqual([cloud, next.cloud].map(revokedTokens), [
          [SECRETS.refresh],
          [SECRETS.refresh],
        ]);
        assert.deepStrictEqual(next.browser.ended, []);
      }),
  );

  it.effect("is sent at the next start, which confirms it", () =>
    Effect.gen(function* () {
      const { browser, cloud, service, revoking } = yield* settledAtStart({
        revocations: waiting,
        revoke: answers.json(200, {}),
      });

      const state = yield* pendingEnds(service);

      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({ notice: "none", revocationPending: false }),
      );
      assert.deepStrictEqual(revoking.held.record, Option.none());
      assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
      assert.deepStrictEqual(browser.ended, []);
    }),
  );

  it.effect(
    "sends only the queued tokens of this cloud line at the start, and keeps the tokens of another line",
    () =>
      Effect.gen(function* () {
        const otherLine = {
          refreshToken: "OtherLineMarker",
          issuer: LATER.issuer,
        };
        const { cloud, revoking } = yield* settledAtStart({
          revocations: JSON.stringify({
            version: 1,
            revocations: [otherLine, ...parsedList(waiting)],
          }),
          revoke: answers.json(200, {}),
        });

        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(
          Option.map(revoking.held.record, (text) => parsedList(text)),
          Option.some([otherLine]),
        );
      }),
  );

  it.effect(
    "sends the queued tokens at the start one at a time, because concurrent revocations revoke the other vaults of the account",
    () =>
      Effect.gen(function* () {
        const first = yield* gate();
        const { cloud, service } = yield* vaultWith([], {
          revocations: JSON.stringify({
            version: 1,
            revocations: [
              ...parsedList(waiting),
              { refreshToken: "SecondMarker", issuer: SCRIPTED_CLOUD.issuer },
            ],
          }),
          revoke: Effect.andThen(first.held, answers.json(200, {})),
        });
        yield* first.reached;
        yield* Effect.repeat(Effect.yieldNow, { times: 20 });
        const whileHeld = revokedTokens(cloud);
        cloud.script.revoke = answers.json(200, {});
        yield* Deferred.succeed(first.release, undefined);
        yield* pendingEnds(service);

        assert.deepStrictEqual(
          whileHeld,
          ["WaitingMarker"],
          "the second revocation left before the first one had an answer",
        );
        assert.deepStrictEqual(revokedTokens(cloud), [
          "WaitingMarker",
          "SecondMarker",
        ]);
      }),
  );

  it.effect(
    "stays for the next start when the start-up send fails at the cloud",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, revoking } = yield* settledAtStart({
          revocations: waiting,
          revoke: answers.text(500, SECRETS.body),
        });

        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(
          Option.map(revoking.held.record, (text) => parsed(text)),
          Option.some(parsed(waiting)),
        );
        assert.deepStrictEqual(browser.ended, []);
      }),
  );

  it.effect(
    "is dropped at the next start when the cloud refuses it for good",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, revoking } = yield* settledAtStart({
          revocations: waiting,
          revoke: answers.json(401, { error: "invalid_client" }),
        });

        const state = yield* pendingEnds(service);
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(revokedTokens(cloud), ["WaitingMarker"]);
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.deepStrictEqual(browser.ended, []);
      }),
  );

  it.effect(
    "sends the revocation of a new sign-out after the start-up revocation of an earlier sign-out, and keeps only the token whose revocation failed",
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

  it.effect(
    "shows the pending line from the start while a queued revocation waits",
    () =>
      Effect.gen(function* () {
        const earlier = yield* gate();
        const { service } = yield* vaultWith([], {
          revocations: waiting,
          revoke: Effect.andThen(earlier.held, answers.json(200, {})),
        });
        yield* earlier.reached;

        const state = yield* service.state;
        yield* Deferred.succeed(earlier.release, undefined);
        const settled = yield* pendingEnds(service);

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: true }),
        );
        assert.deepStrictEqual(
          settled,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
      }),
  );

  it.effect(
    "keeps the pending line until the revocation of a sign-out made during the start-up revocation settles, so the start-up revocation does not end the wait",
    () =>
      Effect.gen(function* () {
        const earlier = yield* gate();
        const later = yield* gate();
        const { cloud, service } = yield* vaultWith([], {
          record: STORED,
          revocations: waiting,
          token: granted,
          me: answers.json(200, ME),
          revoke: Effect.andThen(earlier.held, answers.json(200, {})),
        });
        yield* earlier.reached;
        cloud.script.revoke = Effect.andThen(later.held, answers.json(200, {}));

        const leaving = yield* Effect.forkChild(service.signOut, {
          startImmediately: true,
        });
        yield* Deferred.succeed(earlier.release, undefined);
        yield* later.reached;
        const between = yield* service.state;
        yield* Deferred.succeed(later.release, undefined);
        yield* Fiber.join(leaving);
        const after = yield* service.state;

        assert.deepStrictEqual(revokedTokens(cloud), [
          "WaitingMarker",
          SECRETS.refresh,
        ]);
        assert.deepStrictEqual(
          between,
          AccountState.SignedOut({ notice: "none", revocationPending: true }),
        );
        assert.deepStrictEqual(
          after,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
      }),
  );

  it.effect(
    "shows the pending line at a sign-out with the unsettled mark set while an earlier revocation waits, and queues no revocation of the token with that mark",
    () =>
      Effect.gen(function* () {
        const earlier = yield* gate();
        const now = yield* Clock.currentTimeMillis;
        const { service, revoking } = yield* vaultWith([], {
          record: markedRecordOf(SECRETS.refresh, now),
          revocations: waiting,
          token: answers.transport,
          revoke: Effect.andThen(earlier.held, answers.json(200, {})),
        });
        yield* earlier.reached;

        const leaving = yield* Effect.forkChild(service.signOut, {
          startImmediately: true,
        });
        const state = yield* service.changes.pipe(
          Stream.filter(({ _tag }) => _tag === "SignedOut"),
          Stream.runHead,
          Effect.map((shown) => Option.getOrThrow(shown)),
        );
        const queued = Option.map(revoking.held.record, (text) =>
          parsedList(text),
        );
        yield* Deferred.succeed(earlier.release, undefined);
        yield* Fiber.join(leaving);
        const settled = yield* pendingEnds(service);

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: true }),
        );
        assert.deepStrictEqual(queued, Option.some(parsedList(waiting)));
        assert.deepStrictEqual(
          settled,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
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

  it.effect(
    "waits ten seconds before the next poll when a 429 asks for four seconds",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(60);
        cloud.script.token = polled(polls, () =>
          polls.length === 1
            ? Effect.succeed({
                status: 429,
                body: "",
                headers: { "retry-after": "4" },
              })
            : granted,
        );
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(11));

        assert.deepStrictEqual(polls, [1000, 11_000]);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );

  it.effect("adds five seconds to the wait after a slow_down answer", () =>
    Effect.gen(function* () {
      const { cloud, service } = yield* vault;
      const polls: number[] = [];
      cloud.script.device = codeIssued(60);
      cloud.script.token = polled(polls, () =>
        polls.length === 1
          ? answers.json(400, { error: "slow_down" })
          : granted,
      );
      cloud.script.me = answers.json(200, ME);

      yield* service.signInWithCode;
      yield* TestClock.adjust(Duration.seconds(10));

      assert.deepStrictEqual(polls, [1000, 7000]);
      const state = yield* service.state;
      assert.strictEqual(state._tag, "SignedIn");
    }),
  );

  it.effect("doubles the wait that slow_down set after a lost poll", () =>
    Effect.gen(function* () {
      const { cloud, service } = yield* vault;
      const polls: number[] = [];
      cloud.script.device = codeIssued(60);
      cloud.script.token = polled(polls, () => {
        switch (polls.length) {
          case 1:
            return answers.json(400, { error: "slow_down" });
          case 2:
            return answers.transport;
          default:
            return granted;
        }
      });
      cloud.script.me = answers.json(200, ME);

      yield* service.signInWithCode;
      yield* TestClock.adjust(Duration.seconds(30));

      assert.deepStrictEqual(polls, [1000, 7000, 19_000]);
      const state = yield* service.state;
      assert.strictEqual(state._tag, "SignedIn");
    }),
  );

  it.effect(
    "goes back to the interval of the code after the wait of a refused poll",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(60);
        cloud.script.token = polled(polls, () => {
          switch (polls.length) {
            case 1:
              return Effect.succeed({
                status: 429,
                body: "",
                headers: { "retry-after": "4" },
              });
            case 2:
              return pending;
            default:
              return granted;
          }
        });
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(12));

        assert.deepStrictEqual(polls, [1000, 11_000, 12_000]);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );

  it.effect(
    "ends the browser attempt when you switch to a code during its exchange, so the token answer signs no vault in",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, callback } = yield* vault;
        const exchange = yield* gate();
        const sent: number[] = [];
        cloud.script.device = codeIssued(60);
        cloud.script.token = polled(sent, () =>
          sent.length === 1 ? Effect.andThen(exchange.held, granted) : pending,
        );
        yield* service.signIn;

        const completion = yield* Effect.forkChild(
          service.receiveCallback(callback()),
        );
        yield* exchange.reached;
        yield* service.signInWithCode;
        yield* Deferred.succeed(exchange.release, undefined);
        const outcome = yield* Fiber.join(completion);

        assert.deepStrictEqual(outcome, CallbackOutcome.Withdrawn());
        const state = yield* service.state;
        assert.strictEqual(
          state._tag === "SigningIn" && state.attempt.via._tag,
          "Shown",
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        yield* service.cancelSignIn;
      }),
  );

  it.effect(
    "ends the browser sign-in that a killed app left, so its callback after a cancelled code sign-in signs no vault in",
    () =>
      Effect.gen(function* () {
        const killed = yield* vault;
        yield* killed.service.signIn;
        const stale = killed.callback();
        const {
          cloud,
          pending: store,
          service,
        } = yield* vaultWith([...killed.pending.routes.values()]);
        for (const [state, transaction] of killed.pending.transactions)
          store.transactions.set(state, transaction);
        cloud.script.device = codeIssued(60);
        cloud.script.token = granted;
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* service.cancelSignIn;
        const outcome = yield* service.receiveCallback(stale);

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        assert.lengthOf(cloud.tokenRequests(), 0);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "cancelled",
            revocationPending: false,
          }),
        );
      }),
  );

  it.effect(
    "shows the reason of the end and Manage account again, with the line of the attempt, after a cancelled sign-in and after a failed one",
    () =>
      Effect.gen(function* () {
        const { cloud, service, callback } = yield* vaultWith([], {
          record: endRecordOf("endedByServer"),
        });
        cloud.script.device = codeIssued(60);
        const row = Effect.map(service.state, (state) => {
          const [shown] = accountRows(state);
          return {
            warning: shown?.warning,
            nextStep: shown?.nextStep,
            actions: shown?.actions?.map(({ label }) => label),
          };
        });
        const endedRow = {
          warning: m.settings_account_signed_out_by_server(),
          actions: [
            m.settings_account_sign_in_action(),
            m.settings_account_manage_action(),
          ],
        };

        yield* service.signIn;
        yield* service.signInWithCode;
        yield* service.cancelSignIn;
        const cancelled = yield* row;
        yield* service.signIn;
        cloud.script.token = rejected;
        yield* service.receiveCallback(callback());
        const failed = yield* row;

        assert.deepStrictEqual(cancelled, {
          ...endedRow,
          nextStep: m.settings_account_sign_in_cancelled(),
        });
        assert.deepStrictEqual(failed, {
          ...endedRow,
          nextStep: m.settings_account_sign_in_failed(),
        });
      }),
  );

  it.effect(
    "waits one minute before the next poll after a 503 that names no time to try again",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(600);
        cloud.script.token = polled(polls, () =>
          polls.length === 1
            ? Effect.succeed({ status: 503, body: "" })
            : granted,
        );
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(60));
        const waited = [...polls];
        yield* TestClock.adjust(Duration.seconds(1));

        assert.deepStrictEqual(waited, [1000]);
        assert.deepStrictEqual(polls, [1000, 61_000]);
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
          AccountState.SignedOut({
            notice: "codeExpired",
            revocationPending: false,
          }),
        );
      }),
  );

  it.effect("stops doubling the wait after lost polls at one minute", () =>
    Effect.gen(function* () {
      const { cloud, service } = yield* vault;
      const polls: number[] = [];
      cloud.script.device = codeIssued(600);
      cloud.script.token = polled(polls, () => answers.transport);

      yield* service.signInWithCode;
      yield* TestClock.adjust(Duration.seconds(200));

      assert.deepStrictEqual(
        polls,
        [1, 3, 7, 15, 31, 63, 123, 183].map((seconds) => seconds * 1000),
      );
      yield* service.cancelSignIn;
    }),
  );

  it.effect(
    "keeps polling after a 502, which is no refusal, with the doubled wait of a lost poll, and signs in when the code is allowed",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(60);
        cloud.script.token = polled(polls, () =>
          polls.length === 1 ? answers.text(502, SECRETS.body) : granted,
        );
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(10));

        assert.deepStrictEqual(polls, [1000, 3000]);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );

  it.effect(
    "ends the code sign-in as failed when a poll gets a 404, which is no refusal and no lost answer",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = codeIssued(60);
        cloud.script.token = polled(polls, () =>
          answers.text(404, SECRETS.body),
        );

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(10));

        assert.deepStrictEqual(polls, [1000]);
        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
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
      assert.deepStrictEqual(
        state,
        AccountState.SignedOut({
          notice: "cancelled",
          revocationPending: false,
        }),
      );
    }),
  );

  it.effect(
    "reads the account to its end when a Cancel comes after the code is allowed and before the first read answers",
    () =>
      Effect.gen(function* () {
        const { cloud, service, settled } = yield* vault;
        const read = yield* gate();
        cloud.script.device = codeIssued(60);
        cloud.script.token = granted;
        cloud.script.me = Effect.andThen(read.held, answers.json(200, ME));

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(1));
        yield* read.reached;
        yield* service.cancelSignIn;
        yield* Deferred.succeed(read.release, undefined);

        const state = yield* settled;
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning: Warning.None() }),
          }),
        );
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
          AccountState.SignedOut({
            notice: "codeExpired",
            revocationPending: false,
          }),
        );
      }),
  );

  it.effect(
    "keeps the sign-in with the time to try again, with no poll, when the cloud refuses the code request with a 429, and allows Try again once that time comes",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        const polls: number[] = [];
        cloud.script.device = Effect.succeed({
          status: 429,
          body: "",
          headers: { "retry-after": "600" },
        });
        cloud.script.token = polled(polls, () => pending);
        const startedAt = yield* Clock.currentTimeMillis;

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(10));
        const refused = yield* service.state;
        yield* TestClock.adjust(Duration.seconds(590));
        const ended = yield* service.state;
        cloud.script.device = codeIssued(60);
        yield* service.signInWithCode;
        const again = yield* service.state;

        assert.deepStrictEqual(polls, []);
        const via = (state: AccountState) =>
          state._tag === "SigningIn" ? state.attempt.via : undefined;
        assert.deepStrictEqual(
          via(refused),
          Via.Refused({
            kind: "limit",
            retryAt: startedAt + 600_000,
            wait: "running",
          }),
        );
        assert.deepStrictEqual(
          via(ended),
          Via.Refused({
            kind: "limit",
            retryAt: startedAt + 600_000,
            wait: "ended",
          }),
        );
        assert.strictEqual(via(again)?._tag, "Shown");
        yield* service.cancelSignIn;
      }),
  );

  it.effect(
    "ends the browser sign-in that a killed app left when it starts, so its late callback signs no vault in after the time to try again of a refused code",
    () =>
      Effect.gen(function* () {
        const killed = yield* vault;
        yield* killed.service.signIn;
        const stale = killed.callback();
        const { cloud, pending, service } = yield* vaultWith([
          ...killed.pending.routes.values(),
        ]);
        for (const [state, transaction] of killed.pending.transactions)
          pending.transactions.set(state, transaction);
        cloud.script.device = Effect.succeed({
          status: 429,
          body: "",
          headers: { "retry-after": "60" },
        });
        cloud.script.token = granted;
        cloud.script.me = answers.json(200, ME);

        yield* service.signInWithCode;
        yield* TestClock.adjust(Duration.seconds(60));
        const outcome = yield* service.receiveCallback(stale);

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        assert.strictEqual(pending.routes.size, 0);
        assert.lengthOf(cloud.tokenRequests(), 0);
        const state = yield* service.state;
        assert.strictEqual(state._tag, "SigningIn");
      }),
  );

  it.effect(
    "keeps the sign-in with the unavailable cloud and its time when the cloud answers the code request with a 503",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        cloud.script.device = Effect.succeed({
          status: 503,
          body: "",
          headers: { "retry-after": "120" },
        });
        const startedAt = yield* Clock.currentTimeMillis;

        yield* service.signInWithCode;
        const refused = yield* service.state;

        assert.deepStrictEqual(
          refused._tag === "SigningIn" ? refused.attempt.via : undefined,
          Via.Refused({
            kind: "unavailable",
            retryAt: startedAt + 120_000,
            wait: "running",
          }),
        );
        yield* service.cancelSignIn;
      }),
  );

  it.effect(
    "keeps Try again off until the time of the code refusal when the wait of an earlier read refusal ends first",
    () =>
      Effect.gen(function* () {
        const { cloud, service, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = refusedWith(429, { code: "TOO_MANY_REQUESTS" }, "60");
        cloud.script.revoke = answers.json(200, {});
        yield* service.reload;
        yield* service.signOut;
        cloud.script.device = refusedWith(429, {}, "600");
        yield* service.signInWithCode;

        yield* TestClock.adjust(Duration.seconds(60));
        const minuteLater = yield* service.state;
        yield* TestClock.adjust(Duration.seconds(540));
        const tenMinutesLater = yield* service.state;

        assert.deepInclude(signInView(minuteLater), {
          kind: "refused",
          tryAgain: "off",
        });
        assert.deepInclude(signInView(tenMinutesLater), {
          kind: "refused",
          tryAgain: "on",
        });
        yield* service.cancelSignIn;
      }),
  );

  it.effect(
    "ends the code sign-in with the line that no code came, and no notice, when the code request gets no answer by the deadline of the transport",
    () =>
      Effect.gen(function* () {
        const cloud = fetchCloud();
        const context = yield* Layer.build(
          layerAccount({
            vaultId: VAULT,
            clientVersion: "2.3.0",
            config: Effect.succeed(SCRIPTED_CLOUD),
          }).pipe(
            Layer.provide([
              memoryTokenStore().layer,
              memoryRevocationStore().layer,
              memoryPendingStore().layer,
              recordingBrowser().layer,
              cloud.layer,
            ]),
          ),
        );
        const service = Context.get(context, Account);
        const sent = Promise.withResolvers<void>();
        cloud.script.me = () => {
          sent.resolve();
          return new Promise<Response>(() => undefined);
        };

        const starting = yield* Effect.forkChild(service.signInWithCode);
        yield* Effect.promise(() => sent.promise);
        const getting = yield* service.state;
        yield* TestClock.adjust(REQUEST_DEADLINE);
        yield* Fiber.join(starting);
        const ended = yield* service.state;

        assert.strictEqual(
          new URL(cloud.requests[0]?.url ?? "about:blank").pathname,
          "/api/auth/device/code",
        );
        assert.deepStrictEqual(
          ended,
          AccountState.SignedOut({
            notice: "codeAnswerLost",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(
          accountRows(ended).map((row) => row.warning),
          [m.settings_account_code_answer_lost()],
        );
        assert.isTrue(closesDialog(getting, ended));
        assert.isUndefined(startEndNotice(getting, ended));
        assert.isUndefined(attemptEndNotice(getting, ended));
      }),
  );

  it.effect(
    "ends the sign-in as failed when the code request fails with no time to try again",
    () =>
      Effect.gen(function* () {
        const { cloud, service } = yield* vault;
        cloud.script.device = answers.text(500, SECRETS.body);

        yield* service.signInWithCode;
        const state = yield* service.state;

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
      }),
  );

  describe("its browser page", () => {
    type CodeVault = Effect.Success<typeof vault>;
    const codePageOpen = (expiresIn = 60) =>
      Effect.gen(function* () {
        const started = yield* vault;
        started.cloud.script.device = codeIssued(expiresIn);
        started.cloud.script.token = pending;
        started.cloud.script.me = answers.json(200, ME);
        yield* started.service.signInWithCode;
        yield* started.service.openCodePage;
        return started;
      });

    it.effect(
      "opens the code page with the code filled in, and closes it when the code is allowed",
      () =>
        Effect.gen(function* () {
          const { browser, cloud, service } = yield* codePageOpen();
          const opened = [...browser.calls];
          cloud.script.token = granted;
          yield* TestClock.adjust(Duration.seconds(1));

          assert.deepStrictEqual(opened, ["open"]);
          assert.deepStrictEqual(browser.opened, [
            `${SCRIPTED_CLOUD.accountOrigin}/device?user_code=ABCD-EFGH`,
          ]);
          assert.strictEqual((yield* service.state)._tag, "SignedIn");
          assert.deepStrictEqual(browser.calls, ["open", "close"]);
          assert.deepStrictEqual(browser.closes, ["ended-in-plugin"]);
        }),
    );

    it.effect.each([
      [
        "the code expires",
        (_started: CodeVault) => TestClock.adjust(Duration.seconds(3)),
      ],
      [
        "the researcher denies the code",
        (started: CodeVault) =>
          Effect.sync(() => {
            started.cloud.script.token = answers.json(400, {
              error: "access_denied",
            });
          }).pipe(Effect.andThen(TestClock.adjust(Duration.seconds(1)))),
      ],
      [
        "the sign-in is cancelled",
        (started: CodeVault) => started.service.cancelSignIn,
      ],
    ] as const)("closes the code page when %s", ([, end]) =>
      Effect.gen(function* () {
        const started = yield* codePageOpen(3);
        yield* end(started);

        assert.deepStrictEqual(started.browser.calls, ["open", "close"]);
        assert.deepStrictEqual(started.browser.closes, ["ended-in-plugin"]);
      }),
    );

    it.effect("closes the code page at the unload of the plugin", () =>
      Effect.gen(function* () {
        const browser = yield* Effect.scoped(
          Effect.map(codePageOpen(), (started) => started.browser),
        );

        assert.deepStrictEqual(browser.calls, ["open", "close"]);
      }),
    );

    it.effect("sends no close at Cancel when the code page did not open", () =>
      Effect.gen(function* () {
        const started = yield* vault;
        started.cloud.script.device = codeIssued(60);
        started.cloud.script.token = pending;
        started.browser.page.refusesOpen = true;
        yield* started.service.signInWithCode;
        const opened = yield* Effect.result(started.service.openCodePage);
        yield* started.service.cancelSignIn;

        assert.isTrue(Result.isFailure(opened));
        assert.deepStrictEqual(started.browser.calls, []);
      }),
    );

    it.effect(
      "closes nothing at a sign-in callback or a sign-out return that names the code attempt, and Cancel still closes the code page",
      () =>
        Effect.gen(function* () {
          const { browser, service } = yield* codePageOpen();
          const waiting = yield* service.state;
          const id = waiting._tag === "SigningIn" ? waiting.attempt.id : "";

          yield* service.receiveCallback({
            state: id,
            code: Redacted.make(SECRETS.code),
            iss: SCRIPTED_CLOUD.issuer,
          });
          yield* service.receiveSignedOut(id);
          const after = [...browser.calls];
          yield* service.cancelSignIn;

          assert.deepStrictEqual(after, ["open"]);
          assert.deepStrictEqual(browser.calls, ["open", "close"]);
        }),
    );

    it.effect(
      "closes no sign-out page when a code sign-in ends, and the return of that sign-out still closes it",
      () =>
        Effect.gen(function* () {
          const { browser, cloud, service, signedIn } = yield* vault;
          yield* signedIn;
          yield* service.signOut;
          const state = new URL(browser.ended[0]!).searchParams.get("state")!;
          cloud.script.device = codeIssued(60);
          cloud.script.token = pending;
          yield* service.signInWithCode;
          yield* service.cancelSignIn;
          const after = [...browser.calls];
          yield* service.receiveSignedOut(state);

          assert.deepStrictEqual(after, ["open", "close"]);
          assert.deepStrictEqual(browser.calls, ["open", "close", "close"]);
        }),
    );
  });
});

describe("the ID token of a session", () => {
  const idToken = (claims: object) =>
    ["e30", Base64Url.encode(JSON.stringify(claims)), "sig"].join(".");
  const SESSION_ID = idToken({ sid: "SessionMarker" });
  const storedId = ({ held }: ReturnType<typeof memoryTokenStore>) =>
    Option.map(
      held.record,
      (text) => (JSON.parse(text) as { readonly idToken?: string }).idToken,
    );
  const hintOf = (url: string | undefined) =>
    Object.fromEntries(new URL(url ?? "https://none.test").searchParams);

  it.effect(
    "keeps the ID token of the record when a refresh answer has none, and sends it with the return address and a new state at the sign-out",
    () =>
      Effect.gen(function* () {
        const started = yield* restartedVault({
          record: JSON.stringify({
            version: 1,
            refreshToken: SECRETS.refresh,
            idToken: SESSION_ID,
            issuer: SCRIPTED_CLOUD.issuer,
          }),
        });
        yield* started.settled;
        const kept = storedId(started.store);

        yield* started.service.signOut;
        const { state, ...sent } = hintOf(started.browser.ended[0]);

        assert.deepStrictEqual(kept, Option.some(SESSION_ID));
        assert.lengthOf(started.browser.ended, 1);
        assert.isTrue(
          started.browser.ended[0]?.startsWith(
            `${SCRIPTED_CLOUD.issuer}/oauth2/end-session?`,
          ),
        );
        assert.deepStrictEqual(sent, {
          id_token_hint: SESSION_ID,
          client_id: OAUTH_CLIENT_ID,
          post_logout_redirect_uri: OAUTH_POST_LOGOUT_REDIRECT_URI,
        });
        assert.isNotEmpty(state);
      }),
  );

  it.effect(
    "stores the ID token of a refresh answer in a record from before the plugin kept one",
    () =>
      Effect.gen(function* () {
        const started = yield* restartedVault({
          token: answers.json(200, { ...TOKENS, id_token: SESSION_ID }),
        });
        yield* started.settled;

        assert.deepStrictEqual(
          storedId(started.store),
          Option.some(SESSION_ID),
        );
      }),
  );

  it.effect(
    "keeps no ID token that names no browser session, and opens the end-session page of the cloud with the return address and a state but no hint",
    () =>
      Effect.gen(function* () {
        const started = yield* restartedVault({
          token: answers.json(200, {
            ...TOKENS,
            id_token: idToken({ sub: "account-1" }),
          }),
        });
        yield* started.settled;
        const kept = storedId(started.store);

        yield* started.service.signOut;

        const { state, ...sent } = hintOf(started.browser.ended[0]);

        assert.deepStrictEqual(kept, Option.some(undefined));
        assert.deepStrictEqual(pagesOf(started.browser.ended), [
          `${SCRIPTED_CLOUD.issuer}/oauth2/end-session`,
        ]);
        assert.deepStrictEqual(sent, {
          client_id: OAUTH_CLIENT_ID,
          post_logout_redirect_uri: OAUTH_POST_LOGOUT_REDIRECT_URI,
        });
        assert.isNotEmpty(state);
      }),
  );
});

describe("the browser page of a sign-out", () => {
  it.effect(
    "closes nothing at the return link of a sign-out that names the state of a waiting sign-in, and the callback of that sign-in still closes its page",
    () =>
      Effect.gen(function* () {
        const { browser, cloud, service, callback } = yield* vault;
        cloud.script.token = granted;
        cloud.script.me = answers.json(200, ME);
        yield* service.signIn;
        const params = callback();

        yield* service.receiveSignedOut(params.state);
        const after = [...browser.calls];
        const waiting = yield* service.state;
        const outcome = yield* service.receiveCallback(params);

        assert.deepStrictEqual(after, ["open"]);
        assert.strictEqual(waiting._tag, "SigningIn");
        assert.deepStrictEqual(outcome, CallbackOutcome.SignedIn());
        assert.deepStrictEqual(browser.calls, ["open", "close"]);
      }),
  );

  it.effect(
    "closes nothing at a sign-in callback that names the state of a sign-out, and the return link of that sign-out still closes its page",
    () =>
      Effect.gen(function* () {
        const { browser, service, signedIn } = yield* vault;
        yield* signedIn;
        yield* service.signOut;
        const state = new URL(browser.ended[0]!).searchParams.get("state")!;

        const outcome = yield* service.receiveCallback({
          state,
          code: Redacted.make(SECRETS.code),
          iss: SCRIPTED_CLOUD.issuer,
        });
        const after = [...browser.calls];
        yield* service.receiveSignedOut(state);

        assert.deepStrictEqual(
          outcome,
          CallbackOutcome.Failed({ reason: "unknown-state" }),
        );
        assert.deepStrictEqual(after, ["open", "close"]);
        assert.deepStrictEqual(browser.calls, ["open", "close", "close"]);
      }),
  );
});

const ROTATED = { ...TOKENS, refresh_token: "RotatedMarker" };
const sentTokens = (cloud: ReturnType<typeof scriptedCloud>) =>
  cloud
    .tokenRequests()
    .map(({ body }) => new URLSearchParams(body).get("refresh_token"));
const NO_CONNECTION = AccountState.SignedIn({
  account: AccountRead.Unread({ warning: Warning.Connection() }),
});
const READ_NO_CONNECTION = AccountState.SignedIn({
  account: AccountRead.Read({ me: ME, warning: Warning.Connection() }),
});

describe("a refresh whose answer is lost", () => {
  const lostRefresh = Effect.gen(function* () {
    const started = yield* vault;
    yield* started.signedIn;
    yield* accessExpires;
    started.cloud.script.token = answers.transport;
    const sentAt = yield* Clock.currentTimeMillis;
    const error = yield* Effect.flip(started.service.api.me);
    return { ...started, sentAt, error };
  });

  it.effect(
    "stores the unsettled mark with the time of the first send in the session record and shows the connection line",
    () =>
      Effect.gen(function* () {
        const { service, store, sentAt, error } = yield* lostRefresh;

        const state = yield* service.state;
        assert.strictEqual(error._tag, "AccountRefreshUnsettled");
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, sentAt)),
        );
        assert.strictEqual(state._tag, "SignedIn");
      }),
  );

  it.effect.each([
    ["4 s", Duration.seconds(4)],
    ["10 minutes", Duration.minutes(10)],
  ] as const)(
    "Tokens-design: sends the same refresh token again at the next read %s after the first send and stays signed in with the new tokens",
    ([, later]) =>
      Effect.gen(function* () {
        const { cloud, service, store } = yield* lostRefresh;
        yield* TestClock.adjust(later);
        cloud.script.token = answers.json(200, ROTATED);

        yield* service.reload;

        const state = yield* service.state;
        assert.deepStrictEqual(sentTokens(cloud).slice(-2), [
          SECRETS.refresh,
          SECRETS.refresh,
        ]);
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning: Warning.None() }),
          }),
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
        yield* TestClock.adjust(Duration.seconds(5));
        const after = yield* service.state;
        assert.deepStrictEqual(after, state);
      }),
  );
  it.effect(
    "Tokens-design: keeps the sign-in, the tokens and the mark for an hour after the lost answer, and sends nothing by itself",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, sentAt } = yield* lostRefresh;
        const sent = cloud.requests.length;

        yield* TestClock.adjust(Duration.hours(1));

        const state = yield* service.state;
        assert.strictEqual(state._tag, "SignedIn");
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, sentAt)),
        );
        assert.lengthOf(cloud.requests, sent);
      }),
  );
  it.effect(
    "Tokens-design: keeps the tokens and the time of the first send when the resend 10 minutes later gets no answer either",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, sentAt } = yield* lostRefresh;
        yield* TestClock.adjust(Duration.minutes(10));

        yield* service.reload;

        const state = yield* service.state;
        assert.deepStrictEqual(state, READ_NO_CONNECTION);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, sentAt)),
        );
        assert.deepStrictEqual(sentTokens(cloud).slice(-2), [
          SECRETS.refresh,
          SECRETS.refresh,
        ]);
      }),
  );
  it.effect(
    "Tokens-design: keeps the tokens with the mark when the first send gets no answer before the 15 s deadline",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        const sentAt = yield* Clock.currentTimeMillis;
        cloud.script.token = Effect.andThen(
          Effect.sleep(Duration.seconds(15)),
          answers.transport,
        );

        const read = yield* Effect.forkChild(Effect.flip(service.api.me));
        yield* TestClock.adjust(Duration.seconds(15));
        const error = yield* Fiber.join(read);

        assert.strictEqual(error._tag, "AccountRefreshUnsettled");
        assert.strictEqual((yield* service.state)._tag, "SignedIn");
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, sentAt)),
        );
      }),
  );
  it.effect(
    "Tokens-neg-resendRefusedKeeps: a resend that gets invalid_grant ends the vault with the neutral text, removes the tokens, and sends that refresh token never again",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store } = yield* lostRefresh;
        yield* TestClock.adjust(Duration.minutes(10));
        cloud.script.token = rejected;

        yield* service.reload;
        const ended = yield* service.state;
        const sent = cloud.tokenRequests().length;
        yield* service.reload;
        const error = yield* Effect.flip(service.api.me);

        assert.deepStrictEqual(
          ended,
          AccountState.SignedOut({
            notice: "none",
            end: "endedByServer",
            revocationPending: false,
          }),
        );
        assert.strictEqual(
          accountRows(ended)[0]?.warning,
          m.settings_account_signed_out_by_server(),
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(endRecordOf("endedByServer")),
        );
        assert.strictEqual(error._tag, "AccountSignedOut");
        assert.lengthOf(cloud.tokenRequests(), sent);
      }),
  );
  it.effect(
    "a sign-out while the unsettled mark is set sends no revocation",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, revoking } = yield* lostRefresh;
        cloud.script.revoke = answers.json(200, {});
        yield* TestClock.adjust(Duration.minutes(10));

        yield* service.signOut;

        const state = yield* service.state;
        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({ notice: "none", revocationPending: false }),
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.deepStrictEqual(revoking.held.record, Option.none());
        assert.lengthOf(cloud.revokeRequests(), 0);
      }),
  );
});

describe("the host check before a refresh", () => {
  const MARKS = ["no mark", "a mark"] as const;
  const PROBE_SECONDS = [0, 2, 4.5, 5.5, 14];
  const READ = AccountState.SignedIn({
    account: AccountRead.Read({ me: ME, warning: Warning.None() }),
  });
  const probesOf = (cloud: ReturnType<typeof scriptedCloud>) =>
    cloud.requests.filter(({ url }) =>
      url.endsWith("/.well-known/openid-configuration"),
    ).length;

  const readAfterProbe = Effect.fnUntraced(function* (
    mark: (typeof MARKS)[number],
    seconds: number,
  ) {
    const { cloud, service, signedIn } = yield* vault;
    yield* signedIn;
    yield* accessExpires;
    if (mark === "a mark") {
      cloud.script.token = answers.transport;
      yield* Effect.flip(service.api.me);
      yield* TestClock.adjust(Duration.millis(300));
    }
    const probes = probesOf(cloud);
    const refreshes = cloud.tokenRequests().length;
    cloud.script.discovery = Effect.andThen(
      Effect.sleep(Duration.seconds(seconds)),
      answers.json(200, { issuer: SCRIPTED_CLOUD.issuer }),
    );
    cloud.script.token = answers.json(200, ROTATED);

    const reading = yield* Effect.forkChild(service.reload);
    yield* TestClock.adjust(Duration.seconds(seconds));
    yield* Fiber.join(reading);
    yield* TestClock.adjust(Duration.seconds(10));

    return {
      state: yield* service.state,
      refreshes: cloud.tokenRequests().length - refreshes,
      probes: probesOf(cloud) - probes,
    };
  });

  it.effect(
    "Tokens-design: a host check of 0, 2, 4.5, 5.5 or 14 s goes before each refresh, with no mark and with a mark, and the read ends with the account",
    () =>
      Effect.gen(function* () {
        const outcomes = [];
        for (const mark of MARKS)
          for (const seconds of PROBE_SECONDS)
            outcomes.push({
              mark,
              seconds,
              ...(yield* readAfterProbe(mark, seconds)),
            });

        assert.deepStrictEqual(
          outcomes,
          MARKS.flatMap((mark) =>
            PROBE_SECONDS.map((seconds) => ({
              mark,
              seconds,
              state: READ,
              refreshes: 1,
              probes: 1,
            })),
          ),
        );
      }),
  );

  it.effect(
    "sends no refresh token while the mark is set and the account host does not answer, and keeps the mark",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        cloud.script.token = answers.transport;
        const sentAt = yield* Clock.currentTimeMillis;
        yield* Effect.flip(service.api.me);
        const refreshes = cloud.tokenRequests().length;
        cloud.script.discovery = answers.transport;
        yield* TestClock.adjust(Duration.minutes(10));

        yield* service.reload;

        const now = yield* service.state;
        assert.deepStrictEqual(now, READ_NO_CONNECTION);
        assert.lengthOf(cloud.tokenRequests(), refreshes);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, sentAt)),
        );
      }),
  );
});

describe("a restart with the unsettled mark in the session record", () => {
  it.effect.each([
    ["3 s", Duration.seconds(3)],
    ["a day", Duration.days(1)],
  ] as const)(
    "sends the same refresh token again at a start %s after the first send and clears the unsettled mark",
    ([, later]) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(later);
        const { cloud, store, settled } = yield* restartedVault({
          record: markedRecordOf(SECRETS.refresh, 0),
          token: answers.json(200, ROTATED),
        });

        const state = yield* settled;

        assert.deepStrictEqual(sentTokens(cloud), [SECRETS.refresh]);
        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning: Warning.None() }),
          }),
        );
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
      }),
  );
  it.effect(
    "keeps the tokens and the mark for a day when the resend at the start gets no answer",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(Duration.seconds(2));
        const { cloud, service, store, settled } = yield* restartedVault({
          record: markedRecordOf(SECRETS.refresh, 0),
          token: answers.transport,
        });

        const offline = yield* settled;
        yield* TestClock.adjust(Duration.days(1));

        assert.deepStrictEqual(offline, NO_CONNECTION);
        const now = yield* service.state;
        assert.deepStrictEqual(now, NO_CONNECTION);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, 0)),
        );
        assert.deepStrictEqual(sentTokens(cloud), [SECRETS.refresh]);
      }),
  );
  it.effect(
    "a sign-out after a restart with the unsettled mark sends no revocation of that refresh token, and sends the revocation that an earlier sign-out queued",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust(Duration.seconds(2));
        const { cloud, service, store, revoking, settled } =
          yield* restartedVault({
            record: markedRecordOf(SECRETS.refresh, 0),
            revocations: JSON.stringify({
              version: 1,
              revocations: [
                {
                  refreshToken: "EarlierMarker",
                  issuer: SCRIPTED_CLOUD.issuer,
                },
              ],
            }),
            token: refusedWith(429, { code: "TOO_MANY_REQUESTS" }, "20"),
            revoke: answers.json(200, {}),
          });
        yield* settled;

        yield* service.signOut;

        assert.deepStrictEqual(
          cloud
            .revokeRequests()
            .map(({ body }) => new URLSearchParams(body).get("token")),
          ["EarlierMarker"],
        );
        assert.deepStrictEqual(store.held.record, Option.none());
        assert.deepStrictEqual(revoking.held.record, Option.none());
      }),
  );
});

describe("a refresh whose caller stops while it waits for the answer", () => {
  it.effect(
    "takes the answer that comes after the stop and sends the refresh token once",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        yield* accessExpires;
        const { reached, release, held } = yield* gate();
        cloud.script.token = Effect.andThen(held, answers.json(200, ROTATED));

        const read = yield* Effect.forkChild(service.api.me);
        yield* reached;
        const stop = yield* Effect.forkChild(Fiber.interrupt(read), {
          startImmediately: true,
        });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(stop);
        const next = yield* service.api.me;

        assert.deepStrictEqual(next, ME);
        assert.deepStrictEqual(sentTokens(cloud), [null, SECRETS.refresh]);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
      }),
  );

  it.effect(
    "takes the answer of the refresh after a refused read when the caller stops before it comes",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        cloud.script.me = unauthorized;
        const { reached, release, held } = yield* gate();
        cloud.script.token = Effect.andThen(held, answers.json(200, ROTATED));

        const read = yield* Effect.forkChild(service.api.me);
        yield* reached;
        const stop = yield* Effect.forkChild(Fiber.interrupt(read), {
          startImmediately: true,
        });
        cloud.script.me = answers.json(200, ME);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(stop);
        const next = yield* service.api.me;

        assert.deepStrictEqual(next, ME);
        assert.deepStrictEqual(sentTokens(cloud), [null, SECRETS.refresh]);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
      }),
  );

  it.effect(
    "ends the refresh at the deadline of the transport, keeps the tokens with the mark, and sends the same refresh token at the next read",
    () =>
      Effect.gen(function* () {
        const cloud = fetchCloud();
        const store = memoryTokenStore();
        const browser = recordingBrowser();
        const context = yield* Layer.build(
          layerAccount({
            vaultId: VAULT,
            clientVersion: "2.3.0",
            config: Effect.succeed(SCRIPTED_CLOUD),
          }).pipe(
            Layer.provide([
              store.layer,
              memoryRevocationStore().layer,
              memoryPendingStore().layer,
              browser.layer,
              cloud.layer,
            ]),
          ),
        );
        const service = Context.get(context, Account);
        cloud.script.token = () => Response.json(TOKENS);
        cloud.script.me = () => Response.json(ME);
        yield* service.signIn;
        yield* service.receiveCallback({
          state: new URL(browser.opened.at(-1)!).searchParams.get("state")!,
          code: Redacted.make(SECRETS.code),
          iss: SCRIPTED_CLOUD.issuer,
        });
        yield* accessExpires;
        const sent = Promise.withResolvers<void>();
        cloud.script.token = () => {
          sent.resolve();
          return new Promise<Response>(() => undefined);
        };

        const read = yield* Effect.forkChild(service.api.me);
        yield* Effect.promise(() => sent.promise);
        const stop = yield* Effect.forkChild(Fiber.interrupt(read), {
          startImmediately: true,
        });
        cloud.script.token = () => Response.json(TOKENS);
        yield* TestClock.adjust(REQUEST_DEADLINE);
        yield* Fiber.join(stop);
        const marked = store.held.record;
        const next = yield* service.api.me;

        const refreshTokens = cloud.requests
          .filter(({ url }) => url.endsWith("/oauth2/token"))
          .map(({ body }) => new URLSearchParams(body).get("refresh_token"));
        assert.include(
          Option.getOrThrow(marked),
          '"unsettled":{"firstSentAt":',
        );
        assert.deepStrictEqual(next, ME);
        assert.deepStrictEqual(refreshTokens.slice(-2), [
          SECRETS.refresh,
          SECRETS.refresh,
        ]);
      }),
  );
});

describe("a refresh that never leaves the device", () => {
  const INSECURE: CloudConfig = {
    ...SCRIPTED_CLOUD,
    issuer: "http://account.test/api/auth",
  };

  it.effect(
    "keeps the session past 5 s with the connection line at an offline start, and refreshes when the device is online again",
    () =>
      Effect.gen(function* () {
        const { cloud, network, service, store, settled } =
          yield* restartedVault({ online: false });

        const offline = yield* settled;
        yield* TestClock.adjust(Duration.seconds(6));
        const later = yield* service.state;
        const kept = store.held.record;
        network.online = true;
        cloud.script.token = answers.json(200, ROTATED);
        yield* service.reload;
        const online = yield* service.state;

        assert.deepStrictEqual(
          offline,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(later, offline);
        assert.deepStrictEqual(kept, Option.some(STORED));
        assert.deepStrictEqual(
          online,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning: Warning.None() }),
          }),
        );
        assert.deepStrictEqual(sentTokens(cloud), [SECRETS.refresh]);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
      }),
  );

  it.effect(
    "keeps the tokens with the mark past 5 s after a connection failure while the device is online",
    () =>
      Effect.gen(function* () {
        const { service, store, settled } = yield* restartedVault({
          online: true,
          token: answers.transport,
        });

        const offline = yield* settled;
        yield* TestClock.adjust(Duration.seconds(6));

        assert.deepStrictEqual(offline, NO_CONNECTION);
        const now = yield* service.state;
        assert.deepStrictEqual(now, NO_CONNECTION);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(markedRecordOf(SECRETS.refresh, 0)),
        );
      }),
  );
  it.effect(
    "keeps the session past 5 s with the connection line and sends no refresh token at a start while the account host does not answer and the device says it is online, and refreshes when the host answers again",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, settled } = yield* restartedVault({
          online: true,
          discovery: answers.transport,
          token: answers.transport,
        });

        const unanswered = yield* settled;
        yield* TestClock.adjust(Duration.seconds(6));
        const later = yield* service.state;
        const kept = store.held.record;
        const sentWhileUnanswered = sentTokens(cloud);
        cloud.script.discovery = answers.json(200, {
          issuer: SCRIPTED_CLOUD.issuer,
        });
        cloud.script.token = answers.json(200, ROTATED);
        yield* service.reload;
        const answered = yield* service.state;

        assert.deepStrictEqual(
          unanswered,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(later, unanswered);
        assert.deepStrictEqual(kept, Option.some(STORED));
        assert.deepStrictEqual(sentWhileUnanswered, []);
        assert.deepStrictEqual(
          answered,
          AccountState.SignedIn({
            account: AccountRead.Read({ me: ME, warning: Warning.None() }),
          }),
        );
        assert.deepStrictEqual(sentTokens(cloud), [SECRETS.refresh]);
        assert.deepStrictEqual(
          store.held.record,
          Option.some(recordOf("RotatedMarker")),
        );
      }),
  );

  it.effect(
    "keeps the session past 5 s and sends no refresh token when the access token expires while the account host does not answer and the device says it is online",
    () =>
      Effect.gen(function* () {
        const { cloud, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const kept = store.held.record;
        const sentAtSignIn = sentTokens(cloud);
        cloud.script.discovery = answers.transport;
        cloud.script.token = answers.transport;
        yield* accessExpires;

        const error = yield* Effect.flip(service.api.me);
        yield* TestClock.adjust(Duration.seconds(6));
        const state = yield* service.state;

        assert.deepStrictEqual(
          error,
          AccountRefreshUnsettled.make({ reason: "transport" }),
        );
        assert.strictEqual(state._tag, "SignedIn");
        assert.deepStrictEqual(sentTokens(cloud), sentAtSignIn);
        assert.deepStrictEqual(store.held.record, kept);
      }),
  );

  const PORTAL_PAGE: Scripted = Effect.succeed({
    status: 200,
    body: "<html><body>Sign in to the Wi-Fi of the train</body></html>",
    headers: { "content-type": "text/html" },
  });

  it.effect.each([
    ["a captive portal with its login page (200, HTML)", PORTAL_PAGE],
    [
      "a server with the discovery document of another issuer",
      answers.json(200, { issuer: "https://portal.test/api/auth" }),
    ],
    ["a server that answers 404", answers.text(404, "Not Found")],
    [
      "a captive portal that redirects to its login page (302)",
      Effect.succeed({
        status: 302,
        body: "",
        headers: { location: "https://portal.test/login" },
      }),
    ],
  ] as const)(
    "keeps the session past 5 s with the connection line and sends no refresh token at a start while %s answers each request in place of the account host",
    ([, portal]) =>
      Effect.gen(function* () {
        const { cloud, service, store, settled } = yield* restartedVault({
          discovery: portal,
          token: portal,
          me: portal,
        });

        const unread = yield* settled;
        yield* TestClock.adjust(Duration.seconds(6));
        const later = yield* service.state;

        assert.deepStrictEqual(
          unread,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Connection() }),
          }),
        );
        assert.deepStrictEqual(later, unread);
        assert.deepStrictEqual(store.held.record, Option.some(STORED));
        assert.deepStrictEqual(sentTokens(cloud), []);
      }),
  );

  it.effect(
    "asks the account host before a refresh with a GET that carries no credential, refuses a redirect and reads no stored answer",
    () =>
      Effect.gen(function* () {
        const cloud = fetchCloud();
        const browser = recordingBrowser();
        const context = yield* Layer.build(
          layerAccount({
            vaultId: VAULT,
            clientVersion: "2.3.0",
            config: Effect.succeed(SCRIPTED_CLOUD),
          }).pipe(
            Layer.provide([
              memoryTokenStore().layer,
              memoryRevocationStore().layer,
              memoryPendingStore().layer,
              browser.layer,
              cloud.layer,
            ]),
          ),
        );
        const service = Context.get(context, Account);
        cloud.script.token = () => Response.json(TOKENS);
        cloud.script.me = () => Response.json(ME);
        yield* service.signIn;
        yield* service.receiveCallback({
          state: new URL(browser.opened.at(-1)!).searchParams.get("state")!,
          code: Redacted.make(SECRETS.code),
          iss: SCRIPTED_CLOUD.issuer,
        });
        yield* accessExpires;

        yield* service.api.me;

        assert.deepStrictEqual(
          cloud.requests
            .filter(({ url }) =>
              url.endsWith("/.well-known/openid-configuration"),
            )
            .map(({ url, init, headers }) => ({
              url,
              method: init.method,
              redirect: init.redirect,
              credentials: init.credentials,
              cache: init.cache,
              headers,
            })),
          [
            {
              url: `${SCRIPTED_CLOUD.issuer}/.well-known/openid-configuration`,
              method: "GET",
              redirect: "error",
              credentials: "omit",
              cache: "no-store",
              headers: {},
            },
          ],
        );
      }),
  );

  it.effect(
    "sends no forced refresh after a refused read while the device is offline, and keeps the session past 5 s",
    () =>
      Effect.gen(function* () {
        const { cloud, network, service, store, signedIn } = yield* vault;
        yield* signedIn;
        const kept = store.held.record;
        cloud.script.me = unauthorized;
        network.online = false;

        const error = yield* Effect.flip(service.api.me);
        yield* TestClock.adjust(Duration.seconds(6));
        const state = yield* service.state;

        assert.deepStrictEqual(
          error,
          AccountRefreshUnsettled.make({ reason: "transport" }),
        );
        assert.strictEqual(state._tag, "SignedIn");
        assert.deepStrictEqual(sentTokens(cloud), [null]);
        assert.deepStrictEqual(store.held.record, kept);
      }),
  );

  it.effect(
    "sets no unsettled mark when the issuer is not secure, and keeps the session past 5 s",
    () =>
      Effect.gen(function* () {
        const record = recordOf(SECRETS.refresh, INSECURE);
        const { cloud, service, store, settled } = yield* restartedVault({
          config: INSECURE,
          record,
        });

        const state = yield* settled;
        yield* TestClock.adjust(Duration.seconds(6));
        const later = yield* service.state;

        assert.deepStrictEqual(
          state,
          AccountState.SignedIn({
            account: AccountRead.Unread({ warning: Warning.Other() }),
          }),
        );
        assert.deepStrictEqual(later, state);
        assert.deepStrictEqual(store.held.record, Option.some(record));
        assert.lengthOf(cloud.requests, 0);
      }),
  );
});

describe("the address of the code page in the answer of the cloud", () => {
  const PRODUCTION = cloudConfig("production");
  const DEVICE = `${PRODUCTION.accountOrigin}/device`;
  const codeAt = (uri: string, complete?: string) =>
    answers.json(200, {
      device_code: "DeviceMarker",
      user_code: "ABCD-EFGH",
      verification_uri: uri,
      ...(complete === undefined
        ? {}
        : { verification_uri_complete: complete }),
      expires_in: 60,
      interval: 1,
    });
  const signInWith = (config: CloudConfig, answer: Scripted) =>
    Effect.gen(function* () {
      const started = yield* vaultWith([], { config });
      started.cloud.script.device = answer;
      started.cloud.script.token = answers.json(400, {
        error: "authorization_pending",
      });
      yield* started.service.signInWithCode;
      yield* Effect.result(started.service.openCodePage);
      const state = yield* started.service.state;
      yield* started.service.cancelSignIn;
      return { state, opened: started.browser.opened };
    });

  it.effect.each([
    ["a file address", "file:///Applications/Calculator.app"],
    ["http on the account host", "http://account.zotlit.com/device"],
    [
      "the account host of another line",
      "https://account-beta.zotlit.com/device",
    ],
    [
      "a host that only starts with ours",
      "https://account.zotlit.com.evil.example/device",
    ],
    [
      "the account host as user info",
      "https://account.zotlit.com@evil.example/device",
    ],
    [
      "user info before the account host",
      "https://user:pass@account.zotlit.com/device",
    ],
    ["an address that does not parse", "account.zotlit.com/device"],
  ] as const)(
    "ends the sign-in as failed and opens nothing when the complete address is %s",
    ([, address]) =>
      Effect.gen(function* () {
        using logs = captureLogRecords();
        const { state, opened } = yield* signInWith(
          PRODUCTION,
          codeAt(DEVICE, `${address}?user_code=ABCD-EFGH`),
        );

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(opened, []);
        assert.isTrue(logs.records.some(({ level }) => level === "warning"));
        assert.notInclude(JSON.stringify(logs.records), "ABCD-EFGH");
      }),
  );

  it.effect(
    "ends the sign-in as failed and opens nothing when verification_uri is off the account site beside a good complete address",
    () =>
      Effect.gen(function* () {
        const { state, opened } = yield* signInWith(
          PRODUCTION,
          codeAt(
            "file:///Applications/Calculator.app",
            `${DEVICE}?user_code=ABCD-EFGH`,
          ),
        );

        assert.deepStrictEqual(
          state,
          AccountState.SignedOut({
            notice: "failed",
            revocationPending: false,
          }),
        );
        assert.deepStrictEqual(opened, []);
      }),
  );

  it.effect.each([
    ["production", DEVICE, `${DEVICE}?user_code=ABCD-EFGH`],
    ["development", "http://localhost:8898/device", undefined],
  ] as const)(
    "opens the code page on the account site of the %s line",
    ([line, uri, complete]) =>
      Effect.gen(function* () {
        const { state, opened } = yield* signInWith(
          cloudConfig(line),
          codeAt(uri, complete),
        );

        assert.strictEqual(state._tag, "SigningIn");
        assert.deepStrictEqual(opened, [`${uri}?user_code=ABCD-EFGH`]);
      }),
  );
});
