# @zotlit/cloud-testing

## Parity with ZotLit Cloud

- **Account server.** Its options and its seed (the public client of Obsidian with its redirect URI, the device-code client of Zotero, the scopes, the api resource) follow the account Worker of `zotlit-cloud` and read the OAuth and token constants of `@zotlit/cloud-contract`. The seeded client holds the end-session of its post-logout redirect URI: a valid `id_token_hint` with that URI ends the browser session and redirects there with its state; without a hint, a page navigation gets a confirmation page whose form redirects there. Node's `fetch` sends `sec-fetch-mode: cors`, which Better Auth answers with JSON, so a test sends the navigation with `node:http`.
- **Api server.** It accepts the access tokens of the account server: each request verifies the bearer token against the account server's key set with the rules of the api Worker (EdDSA, issuer, audience, `at+jwt`, the client id in `azp`), and the token's subject selects the account.
- **Cross-origin answers.** `src/cors.ts` follows the rule of the two Workers.
- **File server.** It answers as R2 answers a presigned GET address, and its CORS rule is the bucket's. Its 403 has no cross-origin headers, as R2's, so `fetch` rejects in an app; Node's `fetch` checks no CORS, so a client test checks it itself.
- **Storage server.** It answers the Verify Server of Zotero and the storage use as the storage Worker does for an empty file store, with the logins that `POST /v1/webdav_credentials` made. It keeps no file, so a file sync of Zotero against it fails.
- **PDF texts.** They need a copy of the library, which `setLibrary` gives. A search finds nothing, because the stand-in keeps the size of a text and not the text.
- **Refresh-token families.** As in the account Worker, a code or device-code sign-in starts a family, a refresh keeps it, and each access token names it in the claim `family`. A resend of a retired refresh token after the replay window, or a revocation of a rotated one, ends only that family: its refresh tokens go and the api refuses its access tokens. `endSignIns` ends every sign-in of the account.
- **Revocation.** The root `patches/` holds the cloud's patch of `@better-auth/oauth-provider`, so that a second revocation of a refresh token answers 200 and keeps the other sign-ins of the account.

## Use

- A test derives two strings from the origins. The issuer is `${cloud.accountOrigin}/api/auth`: the `iss` of the callback and of each token. The api audience is `${cloud.apiOrigin}/`, with the final slash: the `resource` of the authorize and token requests.
- `closeAccountHostAt("request")` closes the account host when the next token request arrives, before the account server reads it; `closeAccountHostAt("answer")` closes it after the account server answered, so the refresh rotates and its answer is lost. A Chromium client sends a request again when a reused connection closes before the answer; the closed host refuses that resend, so the loss also holds for Obsidian. `openAccountHost` opens it again.
- The api refuses an access token issued in or before the second that `endSignIns` returns, so a sign-in that must succeed after it waits until the clock is past that second.
- The device routes allow 5 reviews, approvals and denials of a code in 600 s for each stand-in, because all its requests share one address.
- `setZotero` gives an account a Zotero connection (`FakeZoteroConnection` of the contract's fake); its `status` and `keyCheck` set the answers of the connection and of a key check.
- **Node tests.** Start a stand-in per case or per file, and stop it in the release step.
- **Journeys.** Vitest and Obsidian run in one Run Container, so a journey calls `startCloud` in its own process and Obsidian reaches the two origins on loopback. The plugin under test must take its account and api origins from the stand-in. The Companion cannot: its build holds the addresses, so its journey starts the stand-in with `atDevelopmentOrigins`, and the Paired Run builds it on the line `development`.
