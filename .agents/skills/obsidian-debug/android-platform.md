# What differs in Obsidian's Android WebView

Observed on a Pixel 7a with Android 17, WebView 158 and Obsidian 1.15.1 (2026-12). [ios-platform.md](ios-platform.md) holds the same facts for iOS, and the two differ. Confirm a fact on the device with [`mobile/cdp-eval.mjs`](mobile/cdp-eval.mjs) when the WebView version moved, and make a device check an acceptance criterion of any ticket that depends on one.

## Identity

- `app.appId` is the absolute path of the vault, `/storage/emulated/0/Documents/<vault name>` for a vault in `Documents`: it holds slashes, as on iOS.

## Storage (OPFS)

- In the page: `createWritable` is on the prototype (seen, not exercised). `createSyncAccessHandle` exists in a Worker only.
- In a Worker, `write(bytes, { at })` past the end of a file works (64 MiB written and flushed in about 250 ms; a 1 MiB read reaches the page in about 5 ms).
- `navigator.storage.persist()` answers `false`, as on iOS: keep there only data that the plugin can fetch or build again.

## Vault files

- `app.vault.adapter` has the methods it has on iOS: a whole file or an append. To write at an offset, use OPFS.
- A call over the native bridge takes longer than on iOS: 1 MiB takes about 210 ms to read and 230 ms to write. [Move files and run a plugin build](android.md#move-files-and-run-a-plugin-build) gives the size at which `requestUrl` fails for the same cause.
- `fetch(app.vault.adapter.getResourcePath(path))` reads 1 MiB in about 35 ms, and its body is a stream. With a `Range` header it answers 206 from the first byte asked for, for every extension, but the body runs to the end of the file while `Content-Range` names the range asked for. Read the number of bytes you asked for from the stream, then cancel it (1 MiB in about 23 ms).
- A file under the config folder (`.obsidian/`) stays out of the vault index, as on iOS.
