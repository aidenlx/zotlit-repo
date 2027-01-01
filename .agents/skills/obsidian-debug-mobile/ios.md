# Obsidian on a real iPhone

The Mac drives the iPhone's Obsidian WebView through Web Inspector with `pymobiledevice3`. The scripts of [SKILL.md](SKILL.md) do the common jobs. Any agent with shell access on the Mac can attach; the owner does what only a hand can do (unlock the phone, answer a permission prompt).

**Hold the phone first**, as [SKILL.md](SKILL.md) tells.

**Drive it with the skill's tools.** Evaluate through `eval.mjs`, starting from a template in [`scripts/`](scripts/). Below, `pmd` stands for `mise x uv@0.13.13 -- uv run --no-project --with pymobiledevice3==11.54.0 pymobiledevice3`: `uv` and `uvx` are not on PATH outside mise. When the device goes silent, ping it and follow [the table](#when-the-device-goes-silent).

Before you design or debug against a platform fact (an API, the vault ID, storage, memory), read [ios-platform.md](ios-platform.md): the iOS WebView differs from the desktop renderer in ways that the desktop tests do not show.

## Start each job on a fresh page

Make `relaunch.mjs` the first command of the job's first hold, and go on when the new page answers and ZotLit is loaded (`app.plugins.plugins.zotlit` in the page). Relaunch again after a series of puts or plugin reloads, before a measurement. Each put, put-back and plugin reload evaluates ZotLit's `main.js` again in the same WebContent process, and WebKit keeps the code of the old evaluations: on the iPhone SE (3 GB, iOS 18.6, 2026-12-13), each evaluation of the 23.65 MB development build kept about 58 MiB, three reloads on a fresh page added 181 MiB, and a put also sends the whole file through the base64 bridge; the page's [limit](#memory) is 1,536 MB.

Android has no such measurement: Chromium on the desktop stayed flat over ten reloads once the console held no logged objects, so an Android job relaunches when a measurement needs a fresh process.

## Attach

1. **Connect.** The owner connects the iPhone over USB, keeps it unlocked with Obsidian in the foreground, and enables Web Inspector under Settings → Apps → Safari → Advanced (iOS 18 and later; Settings → Safari before).
2. **Find the WebView.** Continue when the list shows `Obsidian … capacitor://localhost`. Inside `pnpm device-slot run`, `PYMOBILEDEVICE3_UDID` names the held iPhone, so the call reaches it and no other iPhone.

   ```sh
   pmd webinspector opened-tabs --timeout 6
   ```

3. **Evaluate.** Run a JavaScript file or stdin through `eval.mjs`. It awaits the expression inside the page and prints the settled value.

   ```sh
   node .agents/skills/obsidian-debug-mobile/scripts/eval.mjs .agents/skills/obsidian-debug-mobile/scripts/ios-ping.js --seconds 20
   ```

   Expect vault, `visibility: "visible"` and a `timeOrigin`. Confirm the vault name before any vault write.

The device takes one inspector session at a time, so calls inside one hold queue behind each other. On the iPhone SE (2nd generation) with iOS 18.6 (one timed session, 2026-12-11), a call started right after another waited about 8 s to connect, so back-to-back calls took about 10 s each: a reconnect delay, not a stall. `eval.mjs` ends by itself at its deadline: give it the `--seconds` you can wait and let it exit. Exit 2 (`TIMEOUT`, `NO ANSWER`, `NO PAGE`) means the expression is still running or the inspector is silent; exit 3 (`PAGE RELOADED`) means the page that ran it was replaced.

## When the device goes silent

Run the ping above, then follow the first row that matches:

| Ping result | Cause | Next |
| --- | --- | --- |
| Answers, `timeOrigin` later than your run's | iOS replaced the WebView process: the page reloaded with no message, and plugin state in memory is gone | Record "page reloaded" as the result of that step; read [Memory](#memory) for the reason |
| Answers, same `timeOrigin` | Your expression is still running | Wait, or read its progress from the vault |
| `app` is undefined, or a state with `"vault":null` | Obsidian still opens the vault, or stays on its start page because the vault did not finish opening the last time. A process that ends while a vault opens causes the second one, and a new start alone does not leave that page | Run `relaunch.mjs`, which opens the vault again |
| No answer, twice, 60 s apart | The process was replaced, Obsidian is in the background, or the phone is locked; the ping cannot tell which | Run `relaunch.mjs`. When the phone is locked, iOS refuses the start and the script prints `Device is password protected`: only then ask the owner to unlock it, and continue other work meanwhile |

An evaluation in flight when the process is replaced never returns, so it looks like a locked phone.

usbmuxd can drop the iPhone while its USB device stays on the Mac, and it attaches the phone again only when the USB device appears anew. The cause is unknown. In each of the five drops of 2026-12-10 and 2026-12-11, adb lost the Pixel in the same window. In that state, `/Applications/Xcode.app/Contents/Developer/usr/bin/devicectl list devices` still shows the iPhone as connected, but pymobiledevice3 has no route.

## Start a fresh process

`relaunch.mjs` ends the app and its WebContent process and starts both again; Obsidian reopens the last vault. It is the only command that does so: `background.mjs` leaves and returns with the same process.
The phone must be unlocked. The script waits up to 90 s until the ping answers with the vault name, `visibility: "visible"` and a new `timeOrigin`; this takes about 10 s.

Start an app only with `relaunch.mjs` or `background.mjs`. `pymobiledevice3 developer dvt launch` takes the output of the app. After such a start, the main thread of Obsidian was once found stuck in a `print()`: the page and the screen reader gave no answer, and the screen stayed as it was.

A page reload, a plugin disable and a Worker termination all keep the same WebContent process and the memory it already holds. Relaunch before each memory sample, each timed run that must not inherit state, and each start-up sample.

## Long runs

A run that outlives one evaluation must survive a reload and a dropped session:

- Start it with a short evaluation and poll its state with further short ones.
- Have the code on the device write its progress and partial results to a vault file after each step; read that file after a reload.
- Record `performance.timeOrigin` at the start. A later value that differs by more than a second means the page reloaded: stop polling the old state. The value loses precision through the inspector, so compare with a tolerance.
- Keep any server the device fetches from alive until the device reports done or failed.

## Move files to the phone

The inspector gives no reply to a message above 6 to 9 KB, the lower the more escapes its text has (iPhone SE, iOS 18.6, 2026-12-12). So `ios_page.py` gives a longer expression to the page in parts, and `eval.mjs` takes an expression of any size: 1 MB of text answered in about 30 s. `vault.mjs push` and `install.mjs` write their files over the cable into the folder of Obsidian. `serve.mjs` serves a folder on the Mac's LAN address for the page. The first request from Obsidian makes iOS ask for Local Network access; until the owner allows it, requests fail with "The Internet connection appears to be offline". The first connection to the server makes the macOS firewall ask one time to let node accept incoming connections, and the owner answers it.

A shell with a proxy (Surge) answers the Mac's own `curl` to that address with 503; check it with `curl --noproxy '*'`.

A Worker on the device can `fetch` a LAN `http://` server directly when the server binds the LAN address and answers CORS: the preflight `OPTIONS`, every request header the client sends in `Access-Control-Allow-Headers`, and the response headers the client reads in `Access-Control-Expose-Headers`. Safari reports a refused preflight only as a bare `TypeError` or "Load failed": check the server's CORS answer first.

## Run a plugin build

For a fresh vault, run `disposable-vault.mjs make`. The end of the hold removes it.

Install the build with `install.mjs put`. Before a series of puts, read [Puts and reloads](#memory): each put adds memory to the page. For a desktop-only plugin, set `isDesktopOnly: false` in the manifest of the build folder that you install. When a plugin does not enable, `install.mjs` prints what Obsidian logged to `console.error`; Safari's stack holds no message.

## Workers

The inspector session shows the page only. [`scripts/worker-probe.js`](scripts/worker-probe.js) is the template for both Worker jobs: edit `probe` to run a check inside a Blob-URL Worker and get its value back, or set `vaultPath` to start a built Worker text from the vault and get its `error` events with message, line and column. A Worker that fails at load reaches its RPC client as an error with no message, so start the text this way to read the cause.

Create, await and end each Worker within one evaluation, as `worker-probe.js` does, and [start a fresh process](#start-a-fresh-process) before a Worker check in a page that has run earlier probes. Twice, a home-made session that kept a Blob Worker alive across evaluations in such a page got no answer to the evaluation that created the Worker (iOS 18.6, cause not settled); after a relaunch the unchanged `worker-probe.js` answered.

## Memory

The page has no memory API. Read memory from the Mac:

- **Limit.** The page and its Workers are one `com.apple.WebKit.WebContent` process with a per-process limit set by the device (1,536 MB on a 3 GB iPhone). Above it, iOS kills the process and the page reloads.
- **Baseline.** [Start a fresh process](#start-a-fresh-process) before each sample. A process that has done earlier runs keeps their memory: one started a run at 1,093 MB and was killed, and the same run passed from a fresh 355 MB.
- **Puts and reloads.** A job starts on a fresh page and relaunches after a series of puts or reloads, as [Start each job on a fresh page](#start-each-job-on-a-fresh-page) says. Earlier jobs on the iPhone SE (3 GB, iOS 18.6, 2026-12-12) show the cost: one put took the process from 973 MB to 1,291 MB, and another from 627 MB to 937 MB; three PDF opens, each after a clear of the stored files, took it from 687 MB to 1,212 MB; a page that held 1,002 MB answered no evaluation until `relaunch.mjs` gave a new page.
- **Footprint during a run.** Stream every WebContent process and keep the timestamps; a device can hold a second, idle WebContent process, so match footprint and CPU to your run instead of trusting the newest PID. A 500 ms interval gives a lower bound on the peak.

  ```sh
  pmd developer dvt sysmon process monitor threshold 0 --userspace \
    --key name --key pid --key physFootprint --key cpuTotalUser --duration 600000
  ```

- **After a reload.** `pmd crash ls`, then `crash pull <dir> --match JetsamEvent`. A JetsamEvent that names `com.apple.WebKit.WebContent` with reason `highwater` is a memory kill; `rpages` × 16 KB is the footprint at the kill. iOS does not write a report for every reload, so a missing report leaves the cause open.

## Start-up time

Obsidian's own number for each plugin is the `communityPlugins.<id>` row of Settings → General → "Check for slow startup" → timer button. [Start a fresh process](#start-a-fresh-process) once per sample, then read the breakdown with [`scripts/startup-time.js`](scripts/startup-time.js). The first start after a new `main.js` is the "first start after an update"; later ones are daily starts.

## Search pass

`pnpm --filter @zotlit/obsidian measure:phone-search` runs the release check of the search on the phone and writes its report; `PHONE_MODE` in `apps/obsidian/scripts/phone-search/phone-search.e2e.ts` selects the mode.

## Clean up

Stop any monitor, and end the hold. Leave the test vault as you found it, and name what is still installed in it.

## CLI cache in a restricted workspace

If `pymobiledevice3` fails when it creates its cache under the Mac home directory, use a workspace-local cache. Save this as `.scratch/obsidian-ios/inspector.py`:

```python
from pathlib import Path

from pymobiledevice3 import common
from pymobiledevice3.__main__ import main

common._HOMEFOLDER = Path(__file__).resolve().parent / "device-cache"
main()
```

Replace `pmd` in the commands above with `mise x uv@0.13.13 -- uv run --no-project --with pymobiledevice3==11.54.0 python .scratch/obsidian-ios/inspector.py`. If uv's cache also needs a writable location, set `UV_CACHE_DIR` to a path under `.scratch/`.

See [Apple's iOS inspection guide](https://developer.apple.com/documentation/safari-developer-tools/inspecting-ios) and the [pymobiledevice3 Web Inspector CLI reference](https://doronz88.github.io/pymobiledevice3/latest/cli/webinspector/).
