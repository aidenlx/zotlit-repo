# @zotlit/account

The account feature of the plugin: the sign-in to ZotLit Cloud in the browser, the account state with its plan, the authorized client of the cloud API, and the Account settings page. A host composes it. The wire format belongs to `@zotlit/cloud-contract`, and `@zotlit/cloud-testing` gives the stand-in that the tests sign in to.

## Layers

Each layer is one folder of `src/` and one runtime zone ([ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)): `core/` is host-free and `obsidian/` uses the `obsidian` module and is in the zone that can load on Obsidian Mobile.

- `core/account.ts` — the `Account` service: `signIn`, `cancelSignIn`, `receiveCallback`, `reload`, the `state` with its `changes`, and `api`, the requests to the cloud API. `layerAccount` builds it from the ports and an `HttpClient`. Each change of the state is an event that `transition` of `core/state.ts` accepts or refuses.
- `core/api.ts` — the requests to the cloud API with the access token and the plugin version. Add an endpoint of the contract here: each request fails with an error that holds a category and the HTTP status.
- `core/transport.ts` — `layerCloudHttpClient`, the one `HttpClient` of the feature: the renderer's `fetch` through Effect's fetch client. A redirect is a failure, a request sends no cookie, reads no cache and carries no tracing header, and one deadline covers a request with its answer body. ZotLit Cloud answers CORS for the origin of the Obsidian desktop page, `app://obsidian.md`. The desktop host of `apps/obsidian` is the one host that composes the feature (`src/features.ts`); the Mobile host (`src/obsidian/mobile/features.ts`) leaves it out, so the desktop page is the one page that calls the cloud.
- `core/ports.ts` — the ports: `PendingStore` (the route record that every vault of the device reads, and the verifier of the vault that started the sign-in), `TokenStore` (the refresh token), and `Browser`. Time comes from Effect's `Clock`. The Obsidian adapter of the route records takes the storage of all vaults, under its own key prefix, from `@zotlit/obsidian-kit/obsidian-device-storage.ts`.
- `core/state.ts` — the account state, its events and `transition`, the one place that knows the legal changes: a sign-in starts only from the signed-out state, the waiting state holds its attempt with the cloud origins that it started with, and only an outcome of that attempt ends the wait. The session of a sign-in keeps those origins for its api requests and its refreshes (`core/account.ts`), so changed origins take effect at the next sign-in. A signed-in state shows its account as loading until the first read ends. The file also holds the callback outcome and the two errors of an api request with no usable token: `AccountSignedOut` and `AccountRefreshUnsettled`. A request fails with one of them before it leaves.
- `core/oauth.ts` — the authorize URL and the token requests. `core/cloud.ts` — the origins of a Cloud Line. `core/page-model.ts` — the rows of the Account page for a state.
- `core/callback-action.ts` — the `obsidian://` action of the callback. It imports nothing, so the host's list of early link actions reads it.
- `obsidian/` — the adapters of the ports, the callback link handler, the Account page, and `feature.ts`.

## Cloud Line

The build defines `__CLOUD_LINE__` from `ZOTLIT_CLOUD_LINE` (`apps/obsidian/scripts/build-base.ts`). `obsidian/feature.ts` exports `account`: with a line it gives the service, the callback action and the Account page; with `null` it gives none of them. A build of the `beta` or `development` line reads an override of the two origins from the vault's local storage under `CLOUD_ORIGINS_KEY` (`obsidian/storage.ts`); a build of the `production` line holds no code that reads it, and the bundle check lists the key as development-only.

## Tests

From this package directory, `pnpm exec vitest run src/<layer>/<file>.test.ts` runs one file. `core/account.test.ts` drives the service through its interface against the stand-in of `@zotlit/cloud-testing`. `core/account-failures.test.ts` drives it against the scripted cloud of `__fixtures__/scripted-cloud.ts` for the answers that the stand-in does not give: a refusal, a lost answer, a malformed answer and an answer that is held. `core/account-logs.test.ts` and `core/transport.test.ts` run the real transport over a `fetch` function of `__fixtures__/fetch-cloud.ts`; the first reads what the plugin logger writes to the console.

## Logs

`core/oauth.ts` and `core/api.ts` are the two modules that send requests. Each turns a failure of the HTTP client into its own error with a fixed category and the HTTP status, so the request and the response, which hold the code, the verifier and the tokens, stay inside them. `TokenRequestFailed` also holds the OAuth error code of a refusal: the account reads it to sign the vault out when the cloud rejects the refresh token, and does not log it. A log line of the account names the operation, the category and the status.
