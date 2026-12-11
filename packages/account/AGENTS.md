# @zotlit/account

- `core/session.ts` — `Account` owns `tokenLock` and holds it around `beginInLock` and `endInLock`; the session takes it itself in `access` and the forced refresh, so call `session.access` and `api.me` outside it: one permit, no re-entry, a deadlock.
- `core/session-record.ts` — `session-record.released.json` holds the record text that each release writes: add a shape there when a release first writes it, and leave each entry as it is.
- `core/api.ts` — add contract endpoints here.
- Only Mobile code imports `core/file-source.ts`.
- `obsidian/storage.ts` — the `TokenStore` adapter uses Obsidian's `SecretStorage`. Obsidian Mobile shares one `SecretStorage` among its vaults, so `vaultSecretIds` names both secrets by one random id in the vault's local storage, which moves with a renamed vault. The typed `SecretStorage` has no delete, so the adapter clears the record with an empty secret ([ADR 0037](../../apps/obsidian/docs/adr/0037-a-remembered-authorization-is-a-per-device-secret-bound-to-the-zotero-server-id.md)).
- On Mobile `obsidian/browser.ts` uses Capacitor's `Browser` global, read only here, because iOS runs `window.open` only inside a tap. No close follows a user close or an Android `obsidian://` return (`browserFinished`, [capacitor-plugins#2610](https://github.com/ionic-team/capacitor-plugins/issues/2610)).
