# What differs in Obsidian's Android WebView

Observed on a Pixel 7a with Android 17, WebView 158 and Obsidian 1.15.1 (2026-12). [ios-platform.md](ios-platform.md) holds the same facts for iOS, and the two differ. Confirm a fact on the device with [`scripts/cdp-eval.mjs`](scripts/cdp-eval.mjs) when the WebView version moved, and make a device check an acceptance criterion of any ticket that depends on one.

## Identity

- `app.appId` is the absolute path of the vault, `/storage/emulated/0/Documents/<vault name>` for a vault in `Documents`: it holds slashes, as on iOS. For a vault in the storage of the app, it is the vault name only (code of Obsidian 1.15.1, and seen on the emulator).

## Storage (OPFS)

- In the page: `createWritable` is on the prototype (seen, not exercised). `createSyncAccessHandle` exists in a Worker only.
- In a Worker, `write(bytes, { at })` past the end of a file works (64 MiB written and flushed in about 250 ms; a 1 MiB read reaches the page in about 5 ms).
- `navigator.storage.persist()` answers `false`, as on iOS: keep there only data that the plugin can fetch or build again.
- `FileSystemFileHandle.move(name)` renames after the sync access handle closed: about 2.5 ms for 0 B and for 1 MiB, content equal (2026-12-11). Onto an existing name it overwrites; with the sync access handle open it throws `NoModificationAllowedError`. The two-argument form that iOS needs, `move(directory, name)`, gave the same answers in desktop Chromium 159 and was not run on the phone.
- On an emulator (`android-35` image) with a sideloaded WebView 133.0.6943.0, `getFileHandle(name, { create: true })` in the page threw `SecurityError` for both names tried, `a.bin` in a new folder and a file at the root, while `getDirectoryHandle` worked ([crbug 393606977](https://crbug.com/393606977)); the flag `--disable-features=FileSystemAccessDirectoryIterationBlocklistCheck` in `/data/local/tmp/webview-command-line` made the calls pass (2026-12-10). Only that build, that call and the page were run. Read from the Chromium source, not run: WebView 132 and 133.0.6943.0 to 133.0.6943.83 have the check, and 133.0.6943.84 and later switch it off. The floor check reads the major version only, so these builds pass it: answer this error from OPFS with a request to update Android System WebView.
- `removeEntry(name)` without `recursive` on a folder that holds a file or a folder throws `InvalidModificationError` (WebView 158, 2026-12-11); WebKit on iOS throws `UnknownError` for the same call ([ios-platform.md](ios-platform.md#storage-opfs)).

## Vault files

- `app.vault.adapter` has the methods it has on iOS: a whole file or an append. To write at an offset, use OPFS.
- A call over the native bridge takes longer than on iOS: 1 MiB takes about 210 ms to read and 230 ms to write. [Network](#network) gives the size at which `requestUrl` fails for the same cause.
- `fetch(app.vault.adapter.getResourcePath(path))` reads 1 MiB in about 35 ms, and its body is a stream. With a `Range` header it answers 206 from the first byte asked for, for every extension, but the body runs to the end of the file while `Content-Range` names the range asked for. Read the number of bytes you asked for from the stream, then cancel it (1 MiB in about 23 ms). Of several range requests at once, some get the `Content-Range` of another (106 of 2,400, Obsidian 1.16.2, 2026-12-29), so read a range with `localServerTurn` of `@zotlit/resource-pack`.
- `navigator.locks` is one for the page and its Workers. A free lock takes about 1 ms on an idle thread, and longer on a busy one: at a start of Obsidian the page waited about 200 ms. The lock of a terminated Worker is free after about 3 ms (2026-12-29).
- A file under the config folder (`.obsidian/`) stays out of the vault index, as on iOS.

## Network

- `requestUrl` base64-encodes the whole body in Java. A body too large for the Java heap ends the app with `java.lang.OutOfMemoryError` at `Base64.encodeToString` in `AppPlugin.requestUrlAndroid`, which the page cannot catch, so check the size before the call. The heap limit of the device sets the size (`adb shell getprop dalvik.vm.heapgrowthlimit`, 256 MB on the Pixel 7a): a fresh process took 32 MiB and ended at 34 MiB. A process that holds more, or a device with a smaller heap limit, ends at a smaller body. `adb logcat -d -b crash` shows the cause. A 24 MiB GET raised the Java heap of `md.obsidian` from 7 MB to 125 MB (`dumpsys meminfo`; `performance.memory` stays flat in buckets).
- `requestUrl` with `method: "HEAD"` sends a real HEAD and reads no body; the Java heap stays at 7 MB. For a `HEAD` answered 400 or above, `requestUrl` rejects with `Stream closed`, and `CapacitorHttp` with the code `FileNotFoundException`: neither gives the status (Pixel 7a, 2026-12-30).
- `Capacitor.Plugins.CapacitorHttp.request` answers with no CORS, and its `readTimeout` ends a silent server. It always parses `application/json`. With `responseType: "arraybuffer"`, another body is base64 with a line break after each 76 characters, but the body of an error is text. It took 32 MiB in a fresh process, as `requestUrl` did (Pixel 7a, Obsidian 1.16.2, 2026-12-30).
- `requestUrl` sends a `Range` header and returns the 206 status and `Content-Range`, as on iOS.
- `fetch` streams the body and showed no such limit up to 256 MiB, the largest size tried: 256 MiB arrived in about 8 s through `adb reverse`. Warm, `requestUrl` took 1.5 to 2 times as long as `fetch` for 2 MiB (3 samples each, 2026-12-11).
- The first request to a host took 6.6 to 6.9 s, later ones 0.4 to 1.2 s (cause not known). Leave it out of a timing, or time it on its own.
- A cross-origin `fetch` needs CORS headers for the origin `http://localhost`, and the preflight rule for `Range` is the one in [Network in ios-platform.md](ios-platform.md#network). Backblaze B2, which refuses a custom scheme, echoes this `http` origin under a `*` rule, so it passes here and fails on iOS. api.zotero.org passes, also with a `Zotero-API-Key` header.
- On a redirect (301, 302, 307, 308) to another port or host, `requestUrl` drops `Authorization`; within one origin it keeps it. The result tells nothing of a redirect, as on iOS.
- A certificate the phone does not trust makes `requestUrl` throw an `Error` that names `SSLHandshakeException`, also with `throw: false`.
- `navigator.connection.type` answers (`wifi` on Wi-Fi). Obsidian ships no Capacitor Network plugin.
- For a phone on another network than the Mac, `adb reverse tcp:<port> tcp:<port>` makes a server on the Mac answer at `http://localhost:<port>` in the page.
