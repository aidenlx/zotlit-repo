# What differs in Obsidian's Android WebView

Observed on a Pixel 7a with Android 17, WebView 158 and Obsidian 1.15.1 (2026-12). [ios-platform.md](ios-platform.md) holds the same facts for iOS, and the two differ. Confirm a fact on the device with [`mobile/cdp-eval.mjs`](mobile/cdp-eval.mjs) when the WebView version moved, and make a device check an acceptance criterion of any ticket that depends on one.

## Identity

- `app.appId` is the absolute path of the vault, `/storage/emulated/0/Documents/<vault name>` for a vault in `Documents`: it holds slashes, as on iOS.

## Storage (OPFS)

- In the page: `createWritable` is on the prototype (seen, not exercised). `createSyncAccessHandle` exists in a Worker only.
- In a Worker, `write(bytes, { at })` past the end of a file works (64 MiB written and flushed in about 250 ms; a 1 MiB read reaches the page in about 5 ms).
- `navigator.storage.persist()` answers `false`, as on iOS: keep there only data that the plugin can fetch or build again.
- WebView 132 and 133.0.6943.0 to 133.0.6943.83 answer every `getFileHandle` in OPFS with `SecurityError`, with and without `create`, in the page and in a Worker, while `getDirectoryHandle` works ([crbug 393606977](https://crbug.com/393606977)). 133.0.6943.84 and later work. Seen on an emulator with a sideloaded 133.0.6943.0, where the flag `--disable-features=FileSystemAccessDirectoryIterationBlocklistCheck` in `/data/local/tmp/webview-command-line` made the calls pass; the version where it ends is read from the Chromium source. The floor check reads the major version only, so these builds pass it: answer this error from OPFS with a request to update Android System WebView.

## Vault files

- `app.vault.adapter` has the methods it has on iOS: a whole file or an append. To write at an offset, use OPFS.
- A call over the native bridge takes longer than on iOS: 1 MiB takes about 210 ms to read and 230 ms to write. [Network](#network) gives the size at which `requestUrl` fails for the same cause.
- `fetch(app.vault.adapter.getResourcePath(path))` reads 1 MiB in about 35 ms, and its body is a stream. With a `Range` header it answers 206 from the first byte asked for, for every extension, but the body runs to the end of the file while `Content-Range` names the range asked for. Read the number of bytes you asked for from the stream, then cancel it (1 MiB in about 23 ms).
- A file under the config folder (`.obsidian/`) stays out of the vault index, as on iOS.

## Network

- `requestUrl` base64-encodes the whole body in Java. A body too large for the Java heap ends the app with `java.lang.OutOfMemoryError` at `Base64.encodeToString` in `AppPlugin.requestUrlAndroid`, which the page cannot catch, so check the size before the call. The heap limit of the device sets the size (`adb shell getprop dalvik.vm.heapgrowthlimit`, 256 MB on the Pixel 7a): a fresh process took 32 MiB and ended at 34 MiB. A process that holds more, or a device with a smaller heap limit, ends at a smaller body. `adb logcat -d -b crash` shows the cause.
- `requestUrl` sends a `Range` header and returns the 206 status and `Content-Range`, as on iOS.
- `fetch` streams the body and has no such limit: 256 MiB arrived in about 8 s through `adb reverse`. A cross-origin `fetch` needs CORS headers for the origin `http://localhost`, and the preflight rule for `Range` is the one in [Network in ios-platform.md](ios-platform.md#network).
- `navigator.connection.type` answers (`wifi` on Wi-Fi). Obsidian ships no Capacitor Network plugin.
- For a phone on another network than the Mac, `adb reverse tcp:<port> tcp:<port>` makes a server on the Mac answer at `http://localhost:<port>` in the page.
