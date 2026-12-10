# @zotlit/account

- `core/session.ts` — `makeSession`, the Tokens session of `Account`. `Account` owns `tokenLock` and holds it around `beginInLock` and `endInLock`; the session takes it itself in `access` and the forced refresh, so call `session.access` and `api.me` outside it: one permit, no re-entry, a deadlock.
- `core/session-record.ts` — the session record, one versioned JSON text per vault: the refresh token, the last ID token that names a browser session (`sid`), the issuer and the unsettled mark. Text that does not decode is no session, and the start-up removes it. Add a field as an optional key.
- `core/callback-action.ts` — the `obsidian://` actions of the callback and of the return after a sign-out. It imports nothing, so the host's list of early link actions reads it.
- On Mobile `obsidian/browser.ts` uses Capacitor's `Browser` global, read only here, because iOS runs `window.open` only inside a tap.
