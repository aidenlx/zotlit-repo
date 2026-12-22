# @zotlit/account

- `core/session.ts` owns `tokenLock` and gives it out as `session.lock`; `Account` holds it around `beginInLock` and `endInLock`.
- `core/session-record.ts` — `session-record.released.json` holds the record text that each release writes: add a shape there when a release first writes it, and leave each entry as it is.
- Only Mobile code imports `core/file-source.ts`.
- `obsidian/zotero-connection.ts` keeps the key of the Zotero connection of the account in memory only: no store, log line or error holds it.
- `obsidian/storage.ts` — the `TokenStore` adapter uses Obsidian's `SecretStorage`. Obsidian Mobile shares one `SecretStorage` among its vaults, so `vaultSecretIds` names both secrets by one random id in the vault's local storage, which moves with a renamed vault. The typed `SecretStorage` has no delete, so the adapter clears the record with an empty secret.
- On Mobile `obsidian/browser.ts` uses Capacitor's `Browser` global, read only here, because iOS runs `window.open` only inside a tap. No close follows a user close or an Android `obsidian://` return (`browserFinished`, [capacitor-plugins#2610](https://github.com/ionic-team/capacitor-plugins/issues/2610)).
