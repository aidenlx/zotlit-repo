# @zotlit/account

- `core/session.ts` — `makeSession`, the Tokens session of `Account`. A refresh with no answer marks the record unsettled with its first-send time; a request resends that token only within 5 s; after it, also at start, the tokens drop. `Account` owns `tokenLock` and holds it around `beginInLock` and `endInLock`; the session takes it itself in `access` and the forced refresh, so call `session.access` and `api.me` outside it: one permit, no re-entry, a deadlock.
- `core/revocation-queue.ts` — `makeRevocationQueue`, the revocations behind the SignOut machine. The start-up resends the tokens of the build's issuer one at a time, and `signOut` sends none while the last refresh has no known outcome: concurrent revocations of one token, or a revocation of a replaced refresh token, revoke the other vaults.
- `core/session-record.ts` — the session record, one versioned JSON text per vault: the refresh token, the last ID token that names a browser session (`sid`), the issuer and the unsettled mark. Text that does not decode is no session, and the start-up removes it. Add a field as an optional key.
- `core/api.ts` — the requests to the cloud API with the access token and the plugin version. Add contract endpoints here.
- `core/ports.ts` — the ports: `PendingStore` (the route record that every vault reads, and the transaction of the vault that started the sign-in), `TokenStore` (the text of the session record, read at each refresh), and `Browser` (`close` names the end: `"returned-by-link"` or `"ended-in-plugin"`; `closedByUser` feeds `AndroidBack`). The `TokenStore` adapter uses Obsidian's `SecretStorage`. Obsidian Mobile shares one `SecretStorage` among its vaults, so `vaultSecretIds` (`obsidian/storage.ts`) names both secrets by one random id in the vault's local storage, which moves with a renamed vault. The typed `SecretStorage` has no delete, so the adapter clears the record with an empty secret ([ADR 0037](../../apps/obsidian/docs/adr/0037-a-remembered-authorization-is-a-per-device-secret-bound-to-the-zotero-server-id.md)).
- `core/state.ts` — the account machine (`AccountMachine`): its state, events and `transition`.
- `core/tokens.ts` (the session), `core/sign-out.ts` (the revocation of the last sign-out), `core/sheet.ts` (the one open browser page) and `core/ended.ts` (the attempts that a callback ended) — the machines beside it.
- `core/callback-action.ts` — the `obsidian://` actions of the callback and of the return after a sign-out. It imports nothing, so the host's list of early link actions reads it.
- On Mobile `obsidian/browser.ts` uses Capacitor's `Browser` global, read only here, because iOS runs `window.open` only inside a tap. No close follows a user close or an Android `obsidian://` return (`browserFinished`, [capacitor-plugins#2610](https://github.com/ionic-team/capacitor-plugins/issues/2610)).

## Models

`models/` holds the TLA+ models of the session (`Tokens`) and the sign-in attempt (`PluginAttempt`) with their configs.

## Logs

`core/oauth.ts` and `core/api.ts` each turn an HTTP client failure into its own error with a fixed category and the HTTP status, so the request and response, which hold the code, the verifier and the tokens, stay inside them. `TokenRequestFailed` also holds decisions and no text of the answer: `invalidGrant`, the device answer and the refusal.
