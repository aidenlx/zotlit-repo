# What differs in Obsidian's iOS WebView

Observed on one iPhone SE (2nd generation, iPhone12,8) with iOS 18.6, its WebKit (the user agent gives the frozen token `AppleWebKit/605.1.15`) and Obsidian 1.15.1, in 2026-11 and on 2026-12-11. Every timing below is that phone's. [android-platform.md](android-platform.md) holds the same facts for Android, and the two differ. Desktop tests pass on all of these, because Node and Electron provide what the device lacks. Confirm a fact on the device with [`scripts/eval.mjs`](scripts/eval.mjs) or [`scripts/worker-probe.js`](scripts/worker-probe.js) when the system version moved, and make a device check an acceptance criterion of any ticket that depends on one.

## Identity

- `app.appId` is the vault's path, `documents/<vault name>`: it holds a slash, and it changes when the vault is renamed. On desktop it is 16 hex characters.
- `navigator.userAgent` does not hold the iOS version: iOS 27.3.1 on the iPhone SE says `iPhone OS 18_7`, and iPadOS 27.3 says `Macintosh` (2026-12-24). `await window.Capacitor.Plugins.Device.getInfo()` gives the true one as `osVersion`.

## Missing globals

| Global | Page | Worker | Consequence |
| --- | --- | --- | --- |
| `require` | absent | absent | use Obsidian's globals (`requestUrl`) |
| `Temporal` | absent | absent | a bundle needs the polyfill piece that the product build loads |
| `URLPattern` | absent | absent | Safari ships it from version 26; a module-level use stops the bundle at load |
| `SharedArrayBuffer` | absent | absent | the page is not cross-origin isolated |

A missing global at module load fails the whole bundle. A Worker that fails this way reports an error with no message to its client: read the cause with `worker-probe.js`. A Node test that removes the post-floor APIs catches these only for the APIs on its list, so add each one found here to that list.

## Storage (OPFS)

- In the page: directories and `getFile` only. `createWritable` and `createSyncAccessHandle` are absent.
- In a Worker: `createSyncAccessHandle` works and is fast (2,000 writes of 4 KB and a flush in about 26 ms).
- In a Worker, `write(bytes, { at })` past the end of a file works, so one file can take the parts of a larger file in any order (64 MiB written and flushed in about 170 ms; a 1 MiB read reaches the page in about 1 ms).
- `getDirectoryHandle` refuses a name with a slash ("Name is invalid"); nested handles work.
- `removeEntry(name)` without `recursive` on a folder that holds a file or a folder throws `UnknownError` (iOS 18.6, 2026-12-11), where Chromium throws `InvalidModificationError`. For a missing entry both throw `NotFoundError`, and `getDirectoryHandle` on a file throws `TypeMismatchError`. Do not tell a full folder by the name of the error: list the folder, and remove it only when it is empty.
- `navigator.storage.estimate().usage` only rises within a session, also after files are removed and after a page reload. To check what is stored, walk the OPFS tree and sum the file sizes.
- `navigator.storage.persist()` answers `false`, so the storage stays best-effort: the system may clear it when the device runs short of space. Keep there only data that the plugin can fetch or build again.
- `FileSystemFileHandle.move` takes only `move(directory, name)`. `move(name)` throws `TypeError: Not enough arguments`, though `typeof` says `function`: a floor check by `typeof` or by MDN does not show the form of a call, so run the call on the device.
- `move(directory, name)` renames (2026-12-11). In the page it was run on a 0 B file only (2 ms), since `createWritable` is absent there. In a Worker after the sync access handle closed it took 0 to 1 ms for 0 B, 16 B and 1 MiB, content equal. Onto an existing name it overwrites. With the sync access handle still open iOS allows it, while desktop WebKit (`InvalidStateError`) and Chromium (`NoModificationAllowedError`) refuse it: close the handle first.

## Vault files

- `app.vault.adapter` writes a whole file (`writeBinary`) or adds to its end (`appendBinary`). To write at an offset, use OPFS.
- A `readBinary`, `writeBinary` or `appendBinary` call sends its bytes over the native bridge, which carries them as base64 ([Obsidian's statement](https://forum.obsidian.md/t/bug-mobile-requesturl-has-performance-issue/84177/4)): 1 MiB takes about 25 ms to read and 45 ms to write, against 1 ms and 3 ms in OPFS.
- `fetch(app.vault.adapter.getResourcePath(path))` reads a vault file without the bridge (1 MiB in about 2 ms), and its body is a stream. Of the three extensions tried with a `Range` header, `.mp4` answered 206 with the range, and `.pdf` and `.bin` answered 200 with the whole file.
- A file under the config folder (`.obsidian/`) stays out of the vault index: `app.vault.getAbstractFileByPath` answers `null` for it.

## Network

- `requestUrl` returns the whole response body over the native bridge, as base64 inside one JSON message. A body too large for the free memory ends Obsidian with an abort that the page cannot catch, so check the size before the call. On an iPhone SE (2nd generation, 3 GB) a fresh process took 144 MiB and ended at 160 MiB; a process that had taken 4 to 96 MiB in earlier calls ended at 128 MiB. The crash report `Obsidian-<date>.ips` (`pymobiledevice3 crash ls`) names `NSJSONSerialization` under Capacitor's `JSResult.jsonPayload()`. Android ends at a smaller body: see [Network in android-platform.md](android-platform.md#network).
- `requestUrl` sends a `Range` header and returns the 206 status and `Content-Range`, so it can take a large file in parts.
- `requestUrl` with `method: "HEAD"` sends a real HEAD and reads no body (`arrayBuffer.byteLength` 0).
- `Capacitor.Plugins.CapacitorHttp.request` answers with no CORS. It always parses `application/json`; a body that is not JSON then becomes a sentence of the system about its format. Zotero labels the answer of `file/view/url`, a plain address, as JSON, so read it with `fetch`. Its `connectTimeout` is the limit for silence. With `disableRedirects`, Capacitor opens a new `URLSession` for each request (`CapacitorUrlRequest.getUrlSession`), so no connection is reused: 856 ms against 241 ms to api.zotero.org (median of 12, iPhone SE, 2026-12-30).
- `requestUrl` and `CapacitorHttp` answer from the cache of iOS: a file with an old `Last-Modified` and no `Cache-Control` reached the server one time for 5 requests (iPhone SE, 2026-12-30).
- `fetch` streams the body and showed no such limit up to 256 MiB, the largest size tried: 256 MiB arrived in about 3 s from a server on the LAN. Warm, `requestUrl` took 1.1 to 1.2 times as long as `fetch` for 2 MiB (3 samples each, 2026-12-11).
- A cross-origin `fetch` passes only when the server echoes the origin `capacitor://localhost` (or answers `*`, as api.zotero.org does, also with a `Zotero-API-Key` header). `Access-Control-Allow-Origin: null`, which Backblaze B2 answers for a custom scheme under a `*` rule, is refused with `TypeError: Load failed`, while `requestUrl` reads the same address.
- A cross-origin `fetch` with `Range: bytes=a-b` or `bytes=a-` goes without a preflight. `bytes=-n` and a list of ranges send a preflight, which passes only when the server allows the `range` request header. The page reads `Content-Range` and `ETag` only when the server exposes them.
- `requestUrl` and `fetch` both reach a plain `http://` address on the LAN, so a server on the Mac can feed a test. Only an IP address and a `.local` name were tried; App Transport Security may refuse a plain-http public host name.
- On a redirect (301, 302, 307, 308), `requestUrl` drops `Authorization`, also within one origin: a WebDAV server that redirects inside itself sees no credentials. The result holds the final `status` and headers only, with nothing that tells of the redirect or the final address (2026-12-11).
- A certificate the phone does not trust makes `requestUrl` throw an `Error` whose message names the certificate, also with `throw: false`; there is no status.
- The page cannot tell Wi-Fi from mobile data: `navigator.connection` is absent, and Obsidian ships no Capacitor Network plugin.

## Memory and process

- The page and all its Workers share one WebContent process and its limit; see [Memory in ios.md](ios.md#memory). Work that allocates in a Worker can kill the page.
- A backgrounded app or a locked phone pauses the WebView.

## Text

- `Intl.Segmenter` word boundaries differ from V8's: it can mark an alphanumeric identifier such as `AEPV5LC5` as a non-word. Code that indexes or matches identifiers through word segmentation needs a device check.
