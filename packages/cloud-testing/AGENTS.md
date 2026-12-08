# @zotlit/cloud-testing

A local stand-in of ZotLit Cloud for tests. One call starts an account server and an api server on loopback ports of this process:

- **Account server.** The real Better Auth with the `oauthProvider`, `jwt` and `oauthDeviceAuthorization` plugins on `@better-auth/memory-adapter`. Its options and its seed (the public client, the redirect URI, the scopes, the api resource) follow the account Worker of `zotlit-cloud` and read the OAuth and token constants of `@zotlit/cloud-contract`. The seeded client also holds the device-code grant and the end-session of its post-logout redirect URI: a valid `id_token_hint` with that URI ends the browser session and redirects there with its state; without a hint, a page navigation gets a confirmation page whose form redirects there. Node's `fetch` sends `sec-fetch-mode: cors`, which Better Auth answers with JSON, so a test sends the navigation with `node:http`.
- **Api server.** `layerFake` of `@zotlit/cloud-contract/fake` for `/v1/account` and `/v1/plan`, served as on the api Worker (`Request-Id`, `Retry-After`, problems). It accepts the access tokens of the account server: each request verifies the bearer token against the account server's key set with the rules of the api Worker (EdDSA, issuer, audience, `at+jwt`, the client id in `azp`), and the token's subject selects the account.

The package is test support (`zotlit.layer: "test-support"`): the runtime zone check reports a plugin file that reaches it. Its dependencies are development dependencies.

## Interface

```ts
const cloud = await startCloud(); // or startCloud({ minimumClientVersion: "2.0.0", allowedOrigins: [...], codeIntervalSeconds: 1, codeLifetimeSeconds: 2 })
cloud.accountOrigin;
cloud.apiOrigin;
const account = await cloud.createAccount({ email, password, planUntil });
cloud.setPlan(account.id, { planUntil: null });
await cloud.endRefreshReuse();
await cloud.expireRotatedRefresh();
const endedAt = await cloud.endSignIns(account.id);
cloud.refuseNext("account", { status: 503 });
await cloud.stop();
```

- `startCloud` takes two free ports. Both origins use `127.0.0.1`.
- `minimumClientVersion` is the lowest client version that the api accepts; a lower one gets 426 `client_update_required`. Without the option the api accepts each client version.
- `allowedOrigins` lists the page origins that get a CORS answer; the default is the list of the cloud: `app://obsidian.md` (Obsidian on the desktop), `capacitor://localhost` (Obsidian on iOS) and `http://localhost` (Obsidian on Android). An origin matches as a whole string. `src/cors.ts` follows the rule of the two Workers: the account server answers for the token, revocation and code-request endpoints, the two metadata documents and the key set, with `content-type` as the one request header and `Retry-After` exposed, and refuses a request of an allowed origin that carries a cookie. The api server answers for each route of the contract, refusals included, with `authorization`, `content-type` and the client-version header, and exposes `Request-Id`, `Retry-After` and `WWW-Authenticate`. The preflight of another origin gets 403. A request with no `Origin`, as a Node test sends it, gets its usual answer.
- A test derives two strings from the origins. The issuer is `${cloud.accountOrigin}/api/auth`: the `iss` of the callback and of each token. The api audience is `${cloud.apiOrigin}/`, with the final slash: the `resource` of the authorize and token requests.
- A plan state is `planUntil`, the end of the paid period (wire: `plan_ends_at`). An empty plan state, or a past `planUntil`, gives `null`, and `/v1/plan` answers `plan_required`. `setPlan` replaces the plan state, and a token issued earlier shows the new plan.
- `completeSignIn(authorizeUrl, { email, password, consent? })` does the browser's part of a sign-in over HTTP: it signs in, answers the consent and returns the URL that the browser would open (the redirect URI with `code`, `state` and `iss`, or with `error=access_denied`). The stand-in serves no sign-in or consent page.
- The authorize request and the token request send `resource` = the api audience. A sign-in that names no resource gets an opaque access token, and the api refuses it. The access token lasts `ACCESS_TOKEN_SECONDS` (1 hour), and each refresh retires the refresh token that it used. As on the cloud, a resend of a retired token within `REFRESH_REUSE_SECONDS` (10 s) gets the same answer again, and a later one is a reuse: it gets `invalid_grant` and ends each sign-in of the account as `endSignIns` does, also when the retired token has expired. `endRefreshReuse` ends the window at once, and `expireRotatedRefresh` expires each retired token. `endSignIns` ends each sign-in of an account, as a password reset or Sign out all vaults does on the cloud: it removes the token rows and the approved device codes, so a refresh or a poll of such a code gets `invalid_grant`, and the api refuses an access token issued in or before that second. It returns that second; a sign-in that must succeed after it waits until the clock is past it. The revocation endpoint (`/api/auth/oauth2/revoke`, with `client_id`) retires a refresh token too: a refresh with it is a reuse, and a second revocation of it answers 200 and keeps the other sign-ins of the account. The revocation of a token that a refresh retired ends each sign-in of the account. The root `patches/` holds the cloud's patch of `@better-auth/oauth-provider` for that revocation answer.
- `refuseNext(route, refusal)` queues one refusal of the next request. `"account"` (`GET /v1/account`): a 401 or 503 that the served api answers, with the shared layer's problem, `Request-Id` and 30 s `Retry-After`. `"token"`: a 401, 429 or 503 with an optional `Retry-After` and OAuth JSON. After the queue the route answers as usual.
- The device endpoints answer for the seeded client: `/api/auth/device/code` gives a device code and a user code, and the token endpoint answers `authorization_pending` until the code is answered, and `slow_down` to a poll within the interval. `codeIntervalSeconds` sets that interval (5 by default, as on the cloud), and `codeLifetimeSeconds` the life of a code (600 by default, as on the cloud); the token endpoint answers `expired_token` for a code past its life. `answerCode(accountOrigin, userCode, { email, password, approve? })` does the researcher's part on the website over HTTP with the native device routes, as the code page of the cloud does: it signs in, reviews the code with `GET /api/auth/device?user_code=…` and answers it with `POST /api/auth/device/approve` or `/deny`. A failed step throws an error that names the route and the status. As on the cloud, `/device/token` is closed, and the review, the approval and the denial each allow 5 requests in 600 s per path; the sixth gets 429 with `Retry-After`. Each stand-in counts on its own, and all its requests share one address. The stand-in limits no other route and serves no code page.

## Use

- **Node tests.** Start a stand-in per case or per file, and stop it in the release step.
- **Journeys.** Vitest and Obsidian run in one Run Container, so a journey calls `startCloud` in its own process and Obsidian reaches the two origins on loopback. The plugin under test must take its account and api origins from the stand-in.

`src/cloud.test.ts` holds the proof. Each case goes through this interface except one: the audience and issuer case builds the inner `startApi` of `src/api.ts` with one changed rule and gives it a token and the key set of a running stand-in. The stand-in issues tokens for its one api resource only, so the interface cannot give a token of the same keys for another audience. Run it on Linux with `pnpm test:linux packages/cloud-testing src/cloud.test.ts`.
