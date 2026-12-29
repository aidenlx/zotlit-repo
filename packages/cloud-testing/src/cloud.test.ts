import { assert, describe, it } from "@effect/vitest";
import { Clock, DateTime, Duration, Effect, Fiber, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";
import { TestClock } from "effect/testing";
import { createHash, randomBytes } from "node:crypto";

import {
  ACCESS_TOKEN_SECONDS,
  AccountId,
  BearerAuth,
  CLIENT_VERSION_HEADER,
  FILE_ADDRESS_SECONDS,
  layerClientVersionClient,
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
  REQUEST_ID_HEADER,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

import type { KeySetFetch } from "./auth.ts";
import type { Cloud } from "./index.ts";
import { answerCode, completeSignIn, startApi, startCloud } from "./index.ts";

const PASSWORD = "a long test password";
const ADA = { email: "ada@example.edu", name: "Ada", password: PASSWORD };
const PRO = {
  planUntil: DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
} as const;
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const cloudStandIn = Effect.acquireRelease(
  Effect.promise(() => startCloud()),
  (cloud) => Effect.promise(() => cloud.stop()),
);

const serverTime = TestClock.withLive(Clock.currentTimeMillis);

const audienceOf = (cloud: Cloud) => `${cloud.apiOrigin}/`;
const issuerOf = (cloud: Cloud) => `${cloud.accountOrigin}/api/auth`;

interface TokenAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

async function postForm(
  url: string,
  params: Record<string, string>,
): Promise<TokenAnswer> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: OAUTH_CLIENT_ID, ...params }),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

async function routeStatus(
  url: string,
  method: "GET" | "POST",
  body: object,
): Promise<number> {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
  return response.status;
}

async function sixAnswers(url: string, method: "GET" | "POST") {
  const refused: boolean[] = [];
  let retryAfter: string | null = null;
  for (let sent = 0; sent < 6; sent++) {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      ...(method === "POST"
        ? { body: JSON.stringify({ userCode: "WRONGCDE" }) }
        : {}),
    });
    refused.push(response.status === 429);
    retryAfter = response.headers.get("retry-after");
  }
  return { refused, retryAfter };
}

const revocation = (cloud: Cloud, origin: string, token: string) =>
  fetch(`${cloud.accountOrigin}/api/auth/oauth2/revoke`, {
    method: "POST",
    headers: { origin },
    body: new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      token,
      token_type_hint: "refresh_token",
    }),
  });

const tokenRequest = (cloud: Cloud, params: Record<string, string>) =>
  Effect.promise(() =>
    postForm(`${cloud.accountOrigin}/api/auth/oauth2/token`, params),
  );

const authorize = (cloud: Cloud, { consent = true, resource = true } = {}) =>
  Effect.promise(async () => {
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: OAUTH_CLIENT_ID,
      redirect_uri: OAUTH_REDIRECT_URI,
      scope: OAUTH_SCOPES.join(" "),
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      ...(resource ? { resource: audienceOf(cloud) } : {}),
    });
    const callback = await completeSignIn(
      `${cloud.accountOrigin}/api/auth/oauth2/authorize?${query.toString()}`,
      { email: ADA.email, password: PASSWORD, consent },
    );
    return { verifier, state, callback };
  });

const signIn = Effect.fnUntraced(function* (cloud: Cloud) {
  const { verifier, callback } = yield* authorize(cloud);
  const { body } = yield* tokenRequest(cloud, {
    grant_type: "authorization_code",
    code: callback.searchParams.get("code") ?? "",
    redirect_uri: OAUTH_REDIRECT_URI,
    code_verifier: verifier,
    resource: audienceOf(cloud),
  });
  return {
    accessToken: String(body.access_token),
    refreshToken: String(body.refresh_token),
  };
});

async function discoveryAnswer(cloud: Cloud) {
  try {
    const response = await fetch(
      `${cloud.accountOrigin}/api/auth/.well-known/openid-configuration`,
    );
    return response.status;
  } catch {
    return "no answer";
  }
}

async function keySetOf(cloud: Cloud) {
  const response = await fetch(`${cloud.accountOrigin}/api/auth/jwks`);
  return (await response.json()) as Awaited<ReturnType<KeySetFetch>>;
}

const jwtPart = (token: string, index: 0 | 1): Record<string, unknown> =>
  JSON.parse(
    Buffer.from(token.split(".")[index] ?? "", "base64url").toString(),
  ) as Record<string, unknown>;

const apiClient = (cloud: Cloud, token: string, version = "1.0.0") =>
  HttpApiClient.make(ZotlitApi, { baseUrl: cloud.apiOrigin }).pipe(
    Effect.provide([
      FetchHttpClient.layer,
      HttpApiMiddleware.layerClientSecurity(
        BearerAuth,
        "bearer",
        Effect.succeed(Redacted.make(token)),
      ),
      layerClientVersionClient(version),
    ]),
  );

describe("the cloud stand-in", () => {
  it.effect(
    "answers no request while the account host is closed, then answers on the same origin and still refreshes the sign-in from before",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount({ ...ADA, ...PRO }));
        const { refreshToken } = yield* signIn(cloud);

        yield* Effect.promise(() => cloud.closeAccountHost());
        const closed = yield* Effect.promise(() => discoveryAnswer(cloud));
        yield* Effect.promise(() => cloud.openAccountHost());
        const answered = yield* Effect.promise(() => discoveryAnswer(cloud));
        const { status } = yield* tokenRequest(cloud, {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          resource: audienceOf(cloud),
        });

        assert.strictEqual(closed, "no answer");
        assert.strictEqual(answered, 200);
        assert.strictEqual(status, 200);
      }),
  );

  it.effect(
    "returns api tokens from the authorization-code flow with PKCE",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount(ADA));

        const { verifier, state, callback } = yield* authorize(cloud);

        assert.isTrue(callback.href.startsWith(OAUTH_REDIRECT_URI));
        assert.strictEqual(callback.searchParams.get("state"), state);
        assert.strictEqual(callback.searchParams.get("iss"), issuerOf(cloud));

        const { status, body } = yield* tokenRequest(cloud, {
          grant_type: "authorization_code",
          code: callback.searchParams.get("code") ?? "",
          redirect_uri: OAUTH_REDIRECT_URI,
          code_verifier: verifier,
          resource: audienceOf(cloud),
        });

        assert.strictEqual(status, 200);
        assert.isString(body.refresh_token);
        assert.isString(body.id_token);
        assert.strictEqual(body.expires_in, ACCESS_TOKEN_SECONDS);
        const accessToken = String(body.access_token);
        assert.strictEqual(jwtPart(accessToken, 0).typ, "at+jwt");
        const claims = jwtPart(accessToken, 1);
        assert.strictEqual(
          Number(claims.exp) - Number(claims.iat),
          ACCESS_TOKEN_SECONDS,
        );
        assert.strictEqual(claims.iss, issuerOf(cloud));
        assert.strictEqual(claims.azp, OAUTH_CLIENT_ID);
        assert.include(claims.aud, audienceOf(cloud));
      }),
  );

  it.effect(
    "returns access_denied to the redirect URI when consent is refused",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount(ADA));

        const { callback } = yield* authorize(cloud, { consent: false });

        assert.isTrue(callback.href.startsWith(OAUTH_REDIRECT_URI));
        assert.strictEqual(callback.searchParams.get("error"), "access_denied");
        assert.isNull(callback.searchParams.get("code"));
      }),
  );

  it.effect(
    "answers /v1/account and /v1/plan with the account and its current plan",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() =>
          cloud.createAccount({ ...ADA, ...PRO }),
        );
        const { accessToken } = yield* signIn(cloud);
        const client = yield* apiClient(cloud, accessToken);

        const read = yield* client.account.retrieve();
        const plan = yield* client.account.plan();
        assert.deepStrictEqual(read, {
          object: "account",
          ...account,
          id: AccountId.make(account.id),
          plan_ends_at: DateTime.toDateUtc(PRO.planUntil),
          storage: { used_bytes: 0, quota_bytes: 25_000_000_000 },
        });
        assert.deepStrictEqual(plan, {
          object: "plan",
          ends_at: DateTime.toDateUtc(PRO.planUntil),
        });

        cloud.setPlan(account.id, {});

        const changed = yield* client.account.retrieve();
        assert.strictEqual(changed.plan_ends_at, null);
        assert.strictEqual(changed.storage, null);
        const refused = yield* Effect.flip(client.account.plan());
        assert.deepInclude(refused, {
          _tag: "PlanRequired",
          code: "plan_required",
          pricing_url: lineOrigins("development").pricingUrl,
        });
      }),
  );

  it.effect(
    "answers the stored bytes and the quota of the account, with the size that a file stands for, and holds a read of the account until its release",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() =>
          cloud.createAccount({ ...ADA, ...PRO }),
        );
        const { accessToken } = yield* signIn(cloud);
        const client = yield* apiClient(cloud, accessToken);
        cloud.putFile(account.id, {
          key: "ABCD2345",
          name: "Paper.pdf",
          bytes: new Uint8Array(3),
          reportedSize: 24_800_000_000,
        });

        const read = yield* client.account.retrieve();
        assert.deepStrictEqual(read.storage, {
          used_bytes: 24_800_000_000,
          quota_bytes: 25_000_000_000,
        });

        const { release } = cloud.holdAccountReads();
        let answered = false;
        const held = yield* Effect.forkChild(
          client.account.retrieve().pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                answered = true;
              }),
            ),
          ),
        );
        yield* Effect.sleep("200 millis").pipe(TestClock.withLive);
        assert.isFalse(answered);
        release();
        assert.strictEqual((yield* Fiber.join(held)).object, "account");
      }),
  );

  it.effect(
    "Tokens-neg-noWindow: exchanges a refresh token for a new access token, answers a resend of it within the reuse window with the same answer, and keeps the access tokens of the account",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() => cloud.createAccount(ADA));
        const { accessToken, refreshToken } = yield* signIn(cloud);
        const there = yield* signIn(cloud);
        const refresh = {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          resource: audienceOf(cloud),
        };

        const { status, body } = yield* tokenRequest(cloud, refresh);
        const resent = yield* tokenRequest(cloud, refresh);

        assert.strictEqual(status, 200);
        assert.notStrictEqual(body.access_token, accessToken);
        assert.notStrictEqual(body.refresh_token, refreshToken);
        assert.strictEqual(resent.status, 200);
        assert.strictEqual(resent.body.refresh_token, body.refresh_token);
        for (const token of [String(body.access_token), there.accessToken]) {
          const client = yield* apiClient(cloud, token);
          const read = yield* client.account.retrieve();
          assert.strictEqual(read.id, account.id);
        }
      }),
  );

  it.effect(
    "revokes a refresh token for the page of Obsidian and refuses a refresh with it, which ends only the sign-in of that vault",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount(ADA));
        const { refreshToken } = yield* signIn(cloud);
        const there = yield* signIn(cloud);

        const revoked = yield* Effect.promise(() =>
          revocation(cloud, "app://obsidian.md", refreshToken),
        );

        assert.strictEqual(revoked.status, 200);
        assert.strictEqual(
          revoked.headers.get("access-control-allow-origin"),
          "app://obsidian.md",
        );
        const refresh = yield* tokenRequest(cloud, {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          resource: audienceOf(cloud),
        });
        assert.strictEqual(refresh.status, 400);
        assert.strictEqual(refresh.body.error, "invalid_grant");
        const read = yield* meAnswer(cloud, there.accessToken);
        assert.strictEqual(read.status, 200);
      }),
  );

  it.effect(
    "answers 200 to a second revocation of a refresh token and leaves another sign-in of the account able to refresh",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount(ADA));
        const here = yield* signIn(cloud);
        const there = yield* signIn(cloud);

        const statuses = yield* Effect.promise(async () => {
          const first = await revocation(
            cloud,
            "app://obsidian.md",
            here.refreshToken,
          );
          const second = await revocation(
            cloud,
            "app://obsidian.md",
            here.refreshToken,
          );
          return [first.status, second.status];
        });

        assert.deepStrictEqual(statuses, [200, 200]);
        const refresh = yield* tokenRequest(cloud, {
          grant_type: "refresh_token",
          refresh_token: there.refreshToken,
          resource: audienceOf(cloud),
        });
        assert.strictEqual(refresh.status, 200);
      }),
  );

  it.effect("refuses the opaque token of an exchange without a resource", () =>
    Effect.gen(function* () {
      const cloud = yield* cloudStandIn;
      yield* Effect.promise(() => cloud.createAccount(ADA));
      const { verifier, callback } = yield* authorize(cloud, {
        resource: false,
      });
      const { status, body } = yield* tokenRequest(cloud, {
        grant_type: "authorization_code",
        code: callback.searchParams.get("code") ?? "",
        redirect_uri: OAUTH_REDIRECT_URI,
        code_verifier: verifier,
      });
      const opaque = String(body.access_token);
      const client = yield* apiClient(cloud, opaque);

      const refused = yield* Effect.flip(client.account.retrieve());

      assert.strictEqual(status, 200);
      assert.lengthOf(opaque.split("."), 1);
      assert.deepInclude(refused, { _tag: "Unauthorized" });
    }),
  );

  it.effect("refuses a token that another stand-in issued", () =>
    Effect.gen(function* () {
      const cloud = yield* cloudStandIn;
      const other = yield* cloudStandIn;
      yield* Effect.promise(() => cloud.createAccount(ADA));
      yield* Effect.promise(() => other.createAccount(ADA));
      const { accessToken } = yield* signIn(other);
      const client = yield* apiClient(cloud, accessToken);

      const refused = yield* Effect.flip(client.account.retrieve());

      assert.deepInclude(refused, { _tag: "Unauthorized" });
    }),
  );

  it.effect(
    "refuses a token of its own keys for another audience or issuer",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() => cloud.createAccount(ADA));
        const { accessToken } = yield* signIn(cloud);
        const statusFor = (rules: { issuer: string; apiAudience: string }) =>
          Effect.gen(function* () {
            const api = yield* Effect.acquireRelease(
              Effect.sync(() =>
                startApi({
                  ...rules,
                  minimumClientVersion: "0.0.0",
                  keySet: () => keySetOf(cloud),
                  filesUrl: "http://127.0.0.1:1/",
                  find: () => ({ account, plan: {}, files: [] }),
                  endedAt: () => undefined,
                  familyEndedAt: () => undefined,
                }),
              ),
              ({ dispose }) => Effect.promise(dispose),
            );
            const response = yield* Effect.promise(() =>
              api.handler(
                new Request(`${cloud.apiOrigin}/v1/account`, {
                  headers: {
                    authorization: `Bearer ${accessToken}`,
                    "x-zotlit-client-version": "1.0.0",
                  },
                }),
              ),
            );
            return response.status;
          });
        const rules = {
          issuer: issuerOf(cloud),
          apiAudience: audienceOf(cloud),
        };

        const accepted = yield* statusFor(rules);
        const otherAudience = yield* statusFor({
          ...rules,
          apiAudience: "http://127.0.0.1:1/",
        });
        const otherIssuer = yield* statusFor({
          ...rules,
          issuer: "http://127.0.0.1:1/api/auth",
        });
        assert.deepStrictEqual(
          { accepted, otherAudience, otherIssuer },
          { accepted: 200, otherAudience: 401, otherIssuer: 401 },
        );
      }),
  );

  it.effect(
    "answers client_update_required to a client below its minimum client version",
    () =>
      Effect.gen(function* () {
        const cloud = yield* Effect.acquireRelease(
          Effect.promise(() => startCloud({ minimumClientVersion: "2.0.0" })),
          (started) => Effect.promise(() => started.stop()),
        );
        const account = yield* Effect.promise(() => cloud.createAccount(ADA));
        const { accessToken } = yield* signIn(cloud);
        const below = yield* apiClient(cloud, accessToken, "1.9.9");
        const atMinimum = yield* apiClient(cloud, accessToken, "2.0.0");

        const refused = yield* Effect.flip(below.account.retrieve());
        const read = yield* atMinimum.account.retrieve();

        assert.deepInclude(refused, {
          _tag: "ClientUpdateRequired",
          status: 426,
          code: "client_update_required",
          minimum_version: "2.0.0",
        });
        assert.strictEqual(read.id, account.id);
      }),
  );

  it.effect("answers the device-authorization endpoints", () =>
    Effect.gen(function* () {
      const cloud = yield* cloudStandIn;

      const device = yield* Effect.promise(() =>
        postForm(`${cloud.accountOrigin}/api/auth/device/code`, {
          scope: OAUTH_SCOPES.join(" "),
          resource: audienceOf(cloud),
        }),
      );

      assert.strictEqual(device.status, 200);
      assert.isString(device.body.user_code);
      assert.strictEqual(
        device.body.verification_uri,
        `${cloud.accountOrigin}/device`,
      );
      assert.strictEqual(device.body.expires_in, 600);

      const poll = yield* tokenRequest(cloud, {
        grant_type: DEVICE_CODE_GRANT,
        device_code: String(device.body.device_code),
        resource: audienceOf(cloud),
      });
      assert.strictEqual(poll.status, 400);
      assert.strictEqual(poll.body.error, "authorization_pending");
    }),
  );

  it.effect(
    "takes the answer to a code through the native device routes and keeps /device/token closed",
    () =>
      Effect.gen(function* () {
        const cloud = yield* Effect.acquireRelease(
          Effect.promise(() => startCloud({ codeIntervalSeconds: 1 })),
          (cloud) => Effect.promise(() => cloud.stop()),
        );
        yield* Effect.promise(() => cloud.createAccount({ ...ADA, ...PRO }));
        const device = yield* Effect.promise(() =>
          postForm(`${cloud.accountOrigin}/api/auth/device/code`, {
            scope: OAUTH_SCOPES.join(" "),
            resource: audienceOf(cloud),
          }),
        );
        const userCode = String(device.body.user_code);

        const sessionGrant = yield* Effect.promise(() =>
          routeStatus(`${cloud.accountOrigin}/api/auth/device/token`, "POST", {
            grant_type: DEVICE_CODE_GRANT,
            device_code: String(device.body.device_code),
            client_id: OAUTH_CLIENT_ID,
          }),
        );
        const wrong = yield* Effect.promise(() =>
          answerCode(cloud.accountOrigin, "WRONGCDE", ADA).then(
            () => "answered",
            (error: Error) => error.message,
          ),
        );
        yield* Effect.promise(() =>
          answerCode(cloud.accountOrigin, userCode, ADA),
        );
        yield* TestClock.withLive(Effect.sleep("1100 millis"));
        const poll = yield* tokenRequest(cloud, {
          grant_type: DEVICE_CODE_GRANT,
          device_code: String(device.body.device_code),
          resource: audienceOf(cloud),
        });

        assert.strictEqual(sessionGrant, 404);
        assert.strictEqual(wrong, "/api/auth/device answered 400.");
        assert.strictEqual(poll.status, 200);
        assert.isString(poll.body.access_token);
      }),
  );

  it.effect(
    "refuses the sixth review, approval and denial of a code from one address within 600 s, with Retry-After",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const routes = [
          ["/api/auth/device?user_code=WRONGCDE", "GET"],
          ["/api/auth/device/approve", "POST"],
          ["/api/auth/device/deny", "POST"],
        ] as const;

        const answers = yield* Effect.forEach(
          routes,
          ([path, method]) =>
            Effect.promise(() =>
              sixAnswers(`${cloud.accountOrigin}${path}`, method),
            ),
          { concurrency: 1 },
        );

        const once = {
          refused: [false, false, false, false, false, true],
          retryAfter: "600",
        };
        assert.deepStrictEqual(answers, [once, once, once]);
      }),
  );
});

describe("the cross-origin answers of the cloud stand-in", () => {
  const OBSIDIAN = "app://obsidian.md";
  const tokenUrl = (cloud: Cloud) =>
    `${cloud.accountOrigin}/api/auth/oauth2/token`;
  const crossOrigin = (response: Response) => ({
    status: response.status,
    headers: Object.fromEntries(
      [...response.headers].filter(
        ([name]) => name.startsWith("access-control-") || name === "vary",
      ),
    ),
  });
  const answerOf = async (url: string, init: RequestInit) =>
    crossOrigin(await fetch(url, init));
  const ask = (url: string, init: RequestInit) =>
    Effect.promise(() => answerOf(url, init));
  const preflight = (url: string, origin: string, method: string) =>
    ask(url, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": method },
    });

  it.effect("answers the preflight of Obsidian for the token endpoint", () =>
    Effect.gen(function* () {
      const cloud = yield* cloudStandIn;

      const answer = yield* preflight(tokenUrl(cloud), OBSIDIAN, "POST");

      assert.deepStrictEqual(answer, {
        status: 204,
        headers: {
          "access-control-allow-headers": "content-type",
          "access-control-allow-methods": "POST",
          "access-control-allow-origin": OBSIDIAN,
          "access-control-expose-headers": "Retry-After",
          "access-control-max-age": "7200",
          vary: "Origin",
        },
      });
    }),
  );

  it.effect(
    "answers the preflight of Obsidian for an api route, and names its origin on a refusal of the api",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const me = `${cloud.apiOrigin}/v1/account`;

        const allowed = yield* preflight(me, OBSIDIAN, "GET");
        const unauthorized = yield* ask(me, {
          headers: { origin: OBSIDIAN, "x-zotlit-client-version": "1.0.0" },
        });

        assert.deepStrictEqual(allowed, {
          status: 204,
          headers: {
            "access-control-allow-headers":
              "authorization,content-type,x-zotlit-client-version",
            "access-control-allow-methods": "GET",
            "access-control-allow-origin": OBSIDIAN,
            "access-control-expose-headers":
              "Request-Id,Retry-After,WWW-Authenticate",
            "access-control-max-age": "7200",
            vary: "Origin",
          },
        });
        assert.deepStrictEqual(unauthorized, {
          status: 401,
          headers: {
            "access-control-allow-origin": OBSIDIAN,
            "access-control-expose-headers":
              "Request-Id,Retry-After,WWW-Authenticate",
            vary: "Origin",
          },
        });
      }),
  );

  it.effect(
    "answers the three pages of Obsidian, and refuses a near miss, another origin, and Obsidian when the option names another",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const narrowed = yield* Effect.acquireRelease(
          Effect.promise(() =>
            startCloud({ allowedOrigins: ["https://app.example"] }),
          ),
          (started) => Effect.promise(() => started.stop()),
        );
        const refused = { status: 403, headers: { vary: "Origin" } };

        const other = yield* preflight(
          tokenUrl(cloud),
          "https://evil.example",
          "POST",
        );
        const answered = yield* ask(`${cloud.apiOrigin}/v1/account`, {
          headers: { origin: "https://evil.example" },
        });
        const obsidian = yield* preflight(tokenUrl(narrowed), OBSIDIAN, "POST");
        const named = yield* preflight(
          tokenUrl(narrowed),
          "https://app.example",
          "POST",
        );

        const nearMisses = yield* Effect.forEach(
          [
            "app://obsidian.md.evil.com",
            "app://obsidian.md:1234",
            "app://obsidian.md/",
            "capacitor://localhost.evil.com",
            "http://localhost:8898",
          ],
          (origin) => preflight(tokenUrl(cloud), origin, "POST"),
          { concurrency: 1 },
        );
        const mobile = yield* Effect.forEach(
          ["capacitor://localhost", "http://localhost"],
          (origin) =>
            Effect.map(
              preflight(tokenUrl(cloud), origin, "POST"),
              ({ headers }) => headers["access-control-allow-origin"],
            ),
          { concurrency: 1 },
        );

        assert.deepStrictEqual(other, refused);
        assert.deepStrictEqual(
          nearMisses,
          nearMisses.map(() => refused),
        );
        assert.deepStrictEqual(mobile, [
          "capacitor://localhost",
          "http://localhost",
        ]);
        assert.deepStrictEqual(answered.headers, { vary: "Origin" });
        assert.deepStrictEqual(obsidian, refused);
        assert.strictEqual(
          named.headers["access-control-allow-origin"],
          "https://app.example",
        );
      }),
  );

  it.effect("refuses a token request of Obsidian that carries a cookie", () =>
    Effect.gen(function* () {
      const cloud = yield* cloudStandIn;

      const answer = yield* ask(tokenUrl(cloud), {
        method: "POST",
        headers: {
          origin: OBSIDIAN,
          cookie: "session=1",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ client_id: OAUTH_CLIENT_ID }),
      });

      assert.deepStrictEqual(answer, {
        status: 403,
        headers: {
          "access-control-allow-origin": OBSIDIAN,
          "access-control-expose-headers": "Retry-After",
          vary: "Origin",
        },
      });
    }),
  );

  it.effect(
    "gives no cross-origin answer for a route or a method outside the rule",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;

        const route = yield* preflight(
          `${cloud.accountOrigin}/api/auth/sign-in/email`,
          OBSIDIAN,
          "POST",
        );
        const method = yield* ask(tokenUrl(cloud), {
          headers: { origin: OBSIDIAN },
        });

        assert.deepStrictEqual([route.headers, method.headers], [{}, {}]);
      }),
  );
});

async function apiAnswer(response: Response) {
  return {
    status: response.status,
    retryAfter: response.headers.get("retry-after"),
    requestId: response.headers.get(REQUEST_ID_HEADER),
    cacheControl: response.headers.get("cache-control"),
    contentType: response.headers.get("content-type"),
    body: (await response.json()) as Record<string, unknown>,
  };
}

async function apiRead(cloud: Cloud, path: string, token?: string) {
  const response = await fetch(`${cloud.apiOrigin}${path}`, {
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      [CLIENT_VERSION_HEADER]: "1.0.0",
    },
  });
  return apiAnswer(response);
}

async function fileAddress(cloud: Cloud, token: string, key: string) {
  const response = await fetch(`${cloud.apiOrigin}/v1/file_addresses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      [CLIENT_VERSION_HEADER]: "1.0.0",
    },
    body: JSON.stringify({ file: key }),
  });
  return apiAnswer(response);
}

const meAnswer = (cloud: Cloud, token: string) =>
  Effect.promise(() => apiRead(cloud, "/v1/account", token));

async function tokenRefusal(cloud: Cloud, params: Record<string, string>) {
  const response = await fetch(`${cloud.accountOrigin}/api/auth/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: OAUTH_CLIENT_ID, ...params }),
  });
  return {
    status: response.status,
    retryAfter: response.headers.get("retry-after"),
  };
}

describe("the sign-ins that the cloud stand-in ends", () => {
  it.effect(
    "refuses each access token issued up to the end, answers each refresh with invalid_grant, and accepts a sign-in of a later second",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        const account = yield* Effect.promise(() => cloud.createAccount(ADA));
        const vaults = [yield* signIn(cloud), yield* signIn(cloud)];

        const endedAt = yield* Effect.promise(() =>
          cloud.endSignIns(account.id),
        );
        const now = yield* serverTime;

        assert.isAtMost(endedAt, Math.floor(now / 1000));
        for (const { accessToken, refreshToken } of vaults) {
          const read = yield* meAnswer(cloud, accessToken);
          assert.strictEqual(read.status, 401);
          const refresh = yield* tokenRequest(cloud, {
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            resource: audienceOf(cloud),
          });
          assert.strictEqual(refresh.body.error, "invalid_grant");
        }
        const left = (endedAt + 1) * 1000 - (yield* serverTime);
        yield* TestClock.withLive(
          Effect.sleep(Duration.millis(Math.max(0, left))),
        );
        const later = yield* signIn(cloud);
        const read = yield* meAnswer(cloud, later.accessToken);
        assert.strictEqual(read.status, 200);
      }),
  );

  it.effect(
    "ends an approved device code, so a poll of it gets no tokens",
    () =>
      Effect.gen(function* () {
        const cloud = yield* Effect.acquireRelease(
          Effect.promise(() => startCloud({ codeIntervalSeconds: 1 })),
          (cloud) => Effect.promise(() => cloud.stop()),
        );
        const account = yield* Effect.promise(() => cloud.createAccount(ADA));
        const device = yield* Effect.promise(() =>
          postForm(`${cloud.accountOrigin}/api/auth/device/code`, {
            scope: OAUTH_SCOPES.join(" "),
            resource: audienceOf(cloud),
          }),
        );
        yield* Effect.promise(() =>
          answerCode(cloud.accountOrigin, String(device.body.user_code), ADA),
        );

        yield* Effect.promise(() => cloud.endSignIns(account.id));
        const poll = yield* tokenRequest(cloud, {
          grant_type: DEVICE_CODE_GRANT,
          device_code: String(device.body.device_code),
          resource: audienceOf(cloud),
        });

        assert.deepStrictEqual(poll, {
          status: 400,
          body: {
            error: "invalid_grant",
            error_description: "Invalid device code",
          },
        });
      }),
  );
});

describe("a refresh token that the cloud stand-in finds sent again after its new token was used", () => {
  const vaultsWithSuccessor = Effect.gen(function* () {
    const cloud = yield* cloudStandIn;
    yield* Effect.promise(() => cloud.createAccount(ADA));
    const here = yield* signIn(cloud);
    const there = yield* signIn(cloud);
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: here.refreshToken,
      resource: audienceOf(cloud),
    };
    const used = yield* tokenRequest(cloud, refresh);
    const { body } = yield* tokenRequest(cloud, {
      ...refresh,
      refresh_token: String(used.body.refresh_token),
    });
    const successor = String(body.access_token);
    const before = [
      yield* meAnswer(cloud, successor),
      yield* meAnswer(cloud, there.accessToken),
    ].map(({ status }) => status);
    return {
      cloud,
      there,
      refresh,
      successor,
      successorRefresh: String(body.refresh_token),
      before,
    };
  });

  const afterEnd = Effect.fnUntraced(function* ({
    cloud,
    there,
    successor,
    successorRefresh,
  }: Effect.Success<typeof vaultsWithSuccessor>) {
    const reads = [
      yield* meAnswer(cloud, successor),
      yield* meAnswer(cloud, there.accessToken),
    ].map(({ status }) => status);
    const successorAnswer = yield* tokenRequest(cloud, {
      grant_type: "refresh_token",
      refresh_token: successorRefresh,
      resource: audienceOf(cloud),
    });
    const otherRefresh = yield* tokenRequest(cloud, {
      grant_type: "refresh_token",
      refresh_token: there.refreshToken,
      resource: audienceOf(cloud),
    });
    return {
      reads,
      successor: successorAnswer.body.error,
      otherRefresh: otherRefresh.status,
      otherRead: (yield* meAnswer(
        cloud,
        String(otherRefresh.body.access_token),
      )).status,
    };
  });

  const onlyThatVaultEnded = {
    reads: [401, 200],
    successor: "invalid_grant",
    otherRefresh: 200,
    otherRead: 200,
  };

  it.effect(
    "answers invalid_grant after the reuse window of the cloud and ends only the sign-in of that vault: the api refuses its access tokens, and the other vault of the account reads and refreshes",
    () =>
      Effect.gen(function* () {
        const vaults = yield* vaultsWithSuccessor;
        yield* Effect.promise(() => vaults.cloud.endRefreshReuse());

        const replay = yield* tokenRequest(vaults.cloud, vaults.refresh);
        const after = yield* afterEnd(vaults);

        assert.deepStrictEqual(vaults.before, [200, 200]);
        assert.strictEqual(replay.body.error, "invalid_grant");
        assert.deepStrictEqual(after, onlyThatVaultEnded);
      }),
  );

  it.effect(
    "ends only the sign-in of that vault at the reuse of a retired token that has expired",
    () =>
      Effect.gen(function* () {
        const vaults = yield* vaultsWithSuccessor;
        yield* Effect.promise(() => vaults.cloud.expireRotatedRefresh());

        const replay = yield* tokenRequest(vaults.cloud, vaults.refresh);
        const after = yield* afterEnd(vaults);

        assert.deepStrictEqual(vaults.before, [200, 200]);
        assert.strictEqual(replay.body.error, "invalid_grant");
        assert.deepStrictEqual(after, onlyThatVaultEnded);
      }),
  );

  it.effect(
    "ends only the sign-in of that vault at the revocation of a retired token, and keeps an approved device code of the account",
    () =>
      Effect.gen(function* () {
        const vaults = yield* vaultsWithSuccessor;
        const { cloud, refresh } = vaults;
        const device = yield* Effect.promise(() =>
          postForm(`${cloud.accountOrigin}/api/auth/device/code`, {
            scope: OAUTH_SCOPES.join(" "),
            resource: audienceOf(cloud),
          }),
        );
        yield* Effect.promise(() =>
          answerCode(cloud.accountOrigin, String(device.body.user_code), ADA),
        );
        yield* Effect.promise(() =>
          postForm(`${cloud.accountOrigin}/api/auth/oauth2/revoke`, {
            token: refresh.refresh_token,
            token_type_hint: "refresh_token",
            client_id: OAUTH_CLIENT_ID,
          }),
        );

        const after = yield* afterEnd(vaults);
        const poll = yield* tokenRequest(cloud, {
          grant_type: DEVICE_CODE_GRANT,
          device_code: String(device.body.device_code),
          resource: audienceOf(cloud),
        });

        assert.deepStrictEqual(after, onlyThatVaultEnded);
        assert.strictEqual(poll.status, 200);
        assert.isString(poll.body.refresh_token);
      }),
  );
});

describe("the family of a vault sign-in at the cloud stand-in", () => {
  it.effect(
    "names a new family in the access token of each sign-in and keeps it in the access token of each refresh",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount(ADA));
        const here = yield* signIn(cloud);
        const there = yield* signIn(cloud);

        const { body } = yield* tokenRequest(cloud, {
          grant_type: "refresh_token",
          refresh_token: here.refreshToken,
          resource: audienceOf(cloud),
        });
        const families = [
          here.accessToken,
          String(body.access_token),
          there.accessToken,
        ].map((token) => jwtPart(token, 1).family);

        assert.isString(families[0]);
        assert.strictEqual(families[1], families[0]);
        assert.isString(families[2]);
        assert.notStrictEqual(families[2], families[0]);
      }),
  );
});

describe("the account host that the cloud stand-in closes at the next token request", () => {
  const lostRefresh = Effect.fnUntraced(function* (step: "request" | "answer") {
    const cloud = yield* cloudStandIn;
    yield* Effect.promise(() => cloud.createAccount(ADA));
    const { refreshToken } = yield* signIn(cloud);
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      resource: audienceOf(cloud),
    };
    cloud.closeAccountHostAt(step);
    const lost = yield* Effect.promise(() =>
      postForm(`${cloud.accountOrigin}/api/auth/oauth2/token`, refresh).then(
        () => "answered",
        (error: unknown) =>
          error instanceof TypeError ? "no answer" : String(error),
      ),
    );
    const closed = yield* Effect.promise(() => discoveryAnswer(cloud));
    yield* Effect.promise(() => cloud.openAccountHost());
    return { cloud, refresh, lost, closed };
  });

  it.effect(
    "closes before the account server reads the request, so the refresh token stays current after the reuse window",
    () =>
      Effect.gen(function* () {
        const { cloud, refresh, lost, closed } = yield* lostRefresh("request");
        yield* Effect.promise(() => cloud.endRefreshReuse());

        const resent = yield* tokenRequest(cloud, refresh);

        assert.deepStrictEqual([lost, closed], ["no answer", "no answer"]);
        assert.strictEqual(resent.status, 200);
        assert.isString(resent.body.refresh_token);
      }),
  );

  it.effect(
    "Tokens-neg-resendWindow: closes after the account server rotated the refresh token, and a resend gets the same new refresh token, also after the reuse window",
    () =>
      Effect.gen(function* () {
        const { cloud, refresh, lost, closed } = yield* lostRefresh("answer");

        const inWindow = yield* tokenRequest(cloud, refresh);
        yield* Effect.promise(() => cloud.endRefreshReuse());
        const late = yield* tokenRequest(cloud, refresh);

        assert.deepStrictEqual([lost, closed], ["no answer", "no answer"]);
        assert.strictEqual(inWindow.status, 200);
        assert.strictEqual(late.status, 200);
        assert.strictEqual(
          late.body.refresh_token,
          inWindow.body.refresh_token,
        );
      }),
  );
});

describe("the answers of the api stand-in", () => {
  it.effect(
    "answers an unknown api path with a route_missing problem and a Request-Id",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;

        const answer = yield* Effect.promise(() =>
          apiRead(cloud, "/v1/nothing"),
        );

        assert.deepInclude(answer, {
          status: 404,
          contentType: "application/problem+json",
        });
        assert.deepInclude(answer.body, { code: "route_missing" });
        assert.match(answer.requestId ?? "", /^req_/);
      }),
  );
});

describe("the refusals that the cloud stand-in is given", () => {
  it.effect(
    "answers the next request of the route with the refusal and the Retry-After of the served api, then answers as before",
    () =>
      Effect.gen(function* () {
        const cloud = yield* cloudStandIn;
        yield* Effect.promise(() => cloud.createAccount(ADA));
        const { accessToken, refreshToken } = yield* signIn(cloud);
        const refresh = {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          resource: audienceOf(cloud),
        };

        cloud.refuseNext("account", { status: 503 });
        cloud.refuseNext("account", { status: 401 });
        cloud.refuseNext("token", { status: 429, retryAfterSeconds: 20 });
        const unavailable = yield* meAnswer(cloud, accessToken);
        const unauthorized = yield* meAnswer(cloud, accessToken);
        const read = yield* meAnswer(cloud, accessToken);
        const refused = yield* Effect.promise(() =>
          tokenRefusal(cloud, refresh),
        );
        const renewed = yield* tokenRequest(cloud, refresh);

        assert.deepInclude(unavailable, {
          status: 503,
          retryAfter: "30",
          contentType: "application/problem+json",
        });
        assert.deepInclude(unavailable.body, {
          code: "service_unavailable",
          status: 503,
        });
        assert.deepInclude(unauthorized, {
          status: 401,
          contentType: "application/problem+json",
        });
        assert.deepInclude(unauthorized.body, {
          code: "unauthorized",
          status: 401,
        });
        assert.match(unavailable.requestId ?? "", /^req_[0-9a-f]{32}$/);
        assert.match(unauthorized.requestId ?? "", /^req_[0-9a-f]{32}$/);
        assert.match(read.requestId ?? "", /^req_/);
        assert.strictEqual(read.status, 200);
        assert.deepStrictEqual(refused, { status: 429, retryAfter: "20" });
        assert.strictEqual(renewed.status, 200);
      }),
  );
});

async function fileAnswer(url: string, init: RequestInit) {
  const response = await fetch(url, init);
  return {
    status: response.status,
    headers: response.headers,
    contentRange: response.headers.get("content-range"),
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
}

describe("the file route of the cloud stand-in", () => {
  const KEY = "ABCD2345";
  const PDF = new Uint8Array(randomBytes(4096));
  const OBSIDIAN = "app://obsidian.md";

  const withFile = Effect.gen(function* () {
    const cloud = yield* cloudStandIn;
    const account = yield* Effect.promise(() =>
      cloud.createAccount({ ...ADA, ...PRO }),
    );
    const stored = cloud.putFile(account.id, {
      key: KEY,
      name: "storage/../Paper.pdf",
      bytes: PDF,
    });
    const { accessToken } = yield* signIn(cloud);
    return { cloud, account, stored, accessToken };
  });

  const located = (cloud: Cloud, token: string, key = KEY) =>
    Effect.promise(() => fileAddress(cloud, token, key));

  const readRange = (url: string, init: RequestInit = {}) =>
    Effect.promise(() => fileAnswer(url, init));

  it.effect(
    "answers a signed address of a stored PDF that reads a range with 206 and the exact bytes, and refuses HEAD and a second credential as R2 does",
    () =>
      Effect.gen(function* () {
        const { cloud, stored, accessToken } = yield* withFile;

        const answer = yield* located(cloud, accessToken);
        const url = String(answer.body.url);
        const { headers: _rangeHeaders, ...range } = yield* readRange(url, {
          headers: { range: "bytes=10-19" },
        });
        const head = yield* readRange(url, { method: "HEAD" });
        const withToken = yield* readRange(url, {
          headers: {
            range: "bytes=0-9",
            authorization: `Bearer ${accessToken}`,
          },
        });

        assert.strictEqual(answer.status, 200);
        assert.deepInclude(answer.body, {
          object: "file",
          id: KEY,
          size: PDF.byteLength,
          md5: createHash("md5").update(PDF).digest("hex"),
          name: "Paper.pdf",
        });
        assert.deepStrictEqual(stored.md5, answer.body.md5);
        assert.isTrue(url.startsWith(`${cloud.filesOrigin}/raw/`));
        assert.deepStrictEqual(range, {
          status: 206,
          contentRange: `bytes 10-19/${PDF.byteLength}`,
          bytes: PDF.slice(10, 20),
        });
        assert.strictEqual(head.status, 403);
        assert.strictEqual(withToken.status, 400);
      }),
  );

  it.effect(
    "answers the account, the address of a file at both routes and a refusal with Cache-Control: no-store",
    () =>
      Effect.gen(function* () {
        const { cloud, accessToken } = yield* withFile;

        const answers = yield* Effect.promise(() =>
          Promise.all([
            apiRead(cloud, "/v1/account", accessToken),
            apiRead(cloud, `/v1/files/${KEY}`, accessToken),
            fileAddress(cloud, accessToken, KEY),
            apiRead(cloud, "/v1/account"),
          ]),
        );

        assert.deepStrictEqual(
          answers.map(({ status, cacheControl, body }) => [
            status,
            cacheControl,
            body.url === undefined ? undefined : body.id,
          ]),
          [
            [200, "no-store", undefined],
            [200, "no-store", KEY],
            [200, "no-store", KEY],
            [401, "no-store", undefined],
          ],
        );
      }),
  );

  it.effect(
    "clamps a range that runs past the end, and answers 416 to one that starts past it, as R2 does",
    () =>
      Effect.gen(function* () {
        const { cloud, accessToken } = yield* withFile;
        const url = String((yield* located(cloud, accessToken)).body.url);

        const { headers: _tailHeaders, ...tail } = yield* readRange(url, {
          headers: { range: "bytes=4000-5000" },
        });
        const past = yield* readRange(url, {
          headers: { range: "bytes=4096-4105" },
        });

        assert.deepStrictEqual(tail, {
          status: 206,
          contentRange: `bytes 4000-4095/${PDF.byteLength}`,
          bytes: PDF.slice(4000),
        });
        assert.strictEqual(past.status, 416);
      }),
  );

  it.effect(
    "answers 404 at the address of a removed file, and resource_missing at the route",
    () =>
      Effect.gen(function* () {
        const { cloud, account, accessToken } = yield* withFile;
        const url = String((yield* located(cloud, accessToken)).body.url);

        cloud.removeFile(account.id, KEY);
        const read = yield* readRange(url, { headers: { range: "bytes=0-9" } });
        const route = yield* located(cloud, accessToken);

        assert.strictEqual(read.status, 404);
        assert.deepInclude(route.body, {
          code: "resource_missing",
          status: 404,
        });
      }),
  );

  it.effect(
    "refuses a ZIP of several files with 409, an unknown key with 404 and an account with no plan with 402",
    () =>
      Effect.gen(function* () {
        const { cloud, account, accessToken } = yield* withFile;
        cloud.putFile(account.id, {
          key: "ZZZZ2345",
          name: "Paper.zip",
          bytes: PDF,
          kind: "zip",
        });

        const zip = yield* located(cloud, accessToken, "ZZZZ2345");
        const missing = yield* located(cloud, accessToken, "MMMM2345");
        cloud.setPlan(account.id, { planUntil: null });
        const noPlan = yield* located(cloud, accessToken);

        assert.deepInclude(zip, { status: 409 });
        assert.deepInclude(zip.body, { code: "file_not_readable" });
        assert.deepInclude(missing.body, {
          code: "resource_missing",
          status: 404,
        });
        assert.deepInclude(noPlan.body, { code: "plan_required", status: 402 });
      }),
  );

  it.effect(
    "refuses an address past its expiry, and a read that the test refused, with a 403 that has no cross-origin headers, as R2 answers",
    () =>
      Effect.gen(function* () {
        const { cloud, accessToken } = yield* withFile;
        const url = new URL(
          String((yield* located(cloud, accessToken)).body.url),
        );
        const fromObsidian = { headers: { origin: OBSIDIAN } };
        const answerOf = ({
          status,
          headers,
        }: Effect.Success<ReturnType<typeof readRange>>) => ({
          status,
          allowed: headers.get("access-control-allow-origin"),
          exposed: headers.get("access-control-expose-headers"),
          vary: headers.get("vary"),
        });

        cloud.refuseNext("file", { status: 403 });
        const refused = yield* readRange(url.href, fromObsidian);
        const read = yield* readRange(url.href, fromObsidian);
        cloud.ageFileAddresses(FILE_ADDRESS_SECONDS);
        const old = yield* readRange(url.href, fromObsidian);
        const next = String((yield* located(cloud, accessToken)).body.url);
        const renewed = yield* readRange(next, fromObsidian);

        const plain = {
          status: 403,
          allowed: null,
          exposed: null,
          vary: "Origin",
        };
        assert.deepStrictEqual(
          { refused: answerOf(refused), old: answerOf(old) },
          { refused: plain, old: plain },
        );
        assert.deepStrictEqual([read.bytes, renewed.bytes], [PDF, PDF]);
      }),
  );

  it.effect(
    "answers the preflight of Obsidian for the file route and for a range read, and exposes Content-Range",
    () =>
      Effect.gen(function* () {
        const { cloud, accessToken } = yield* withFile;
        const url = String((yield* located(cloud, accessToken)).body.url);
        const preflight = (target: string, headers: string, method = "GET") =>
          readRange(target, {
            method: "OPTIONS",
            headers: {
              origin: OBSIDIAN,
              "access-control-request-method": method,
              "access-control-request-headers": headers,
            },
          });

        const route = yield* preflight(
          `${cloud.apiOrigin}/v1/files/${KEY}`,
          "authorization",
        );
        const addresses = yield* preflight(
          `${cloud.apiOrigin}/v1/file_addresses`,
          `authorization,content-type,${CLIENT_VERSION_HEADER}`,
          "POST",
        );
        const file = yield* preflight(url, "range");
        const read = yield* readRange(url, {
          headers: { origin: OBSIDIAN, range: "bytes=0-0" },
        });

        assert.strictEqual(route.status, 204);
        assert.strictEqual(addresses.status, 204);
        assert.strictEqual(
          addresses.headers.get("access-control-allow-methods"),
          "POST",
        );
        assert.strictEqual(
          addresses.headers.get("access-control-max-age"),
          "7200",
        );
        assert.strictEqual(file.status, 204);
        assert.strictEqual(
          file.headers.get("access-control-allow-headers"),
          "range",
        );
        assert.strictEqual(
          read.headers.get("access-control-allow-origin"),
          OBSIDIAN,
        );
        assert.include(
          read.headers.get("access-control-expose-headers") ?? "",
          "Content-Range",
        );
      }),
  );
});
