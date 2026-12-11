---
name: obsidian-debug-mobile
description: |
  Drive Obsidian on a phone or an Android emulator from the Mac: evaluate code in the page,
  install a plugin build or the Resource Pack, put files in the vault, serve files to the phone,
  send the app to the background, start it again, and read start-up time and memory. Use for any
  check of the plugin on Android or iOS (the Pixel 7a, the iPhone, an emulator), or when a task
  says "verify on the phone".
---

# Obsidian on a phone

Each common job has one script in [`scripts/`](scripts/). Each script works on both phones, finds the held phone by itself, and prints its contract and exit codes with `--help`. Read the `--help` of a script before you use it the first time.

## Steps

1. **See who uses the phones.** Run `pnpm device-slot status`. Done when the phone you need is reachable. When it is not, its line names the cause and who repairs it: run `pnpm device-slot repair` when the line names it, and otherwise report the cause to the owner and wait.
2. **Hold the phone** for the whole job, from the first write to the last read. Put the job in one command, a shell script in `.scratch/` or `sh -c '…'`, and run it as `pnpm device-slot run --device pixel|iphone --wait 10m -- <command>`. For single calls over a longer time, hold the phone with `sleep 86400` as `pnpm device-slot --help` tells.
3. **Do each job with its script**, from the repo root: `node .agents/skills/obsidian-debug-mobile/scripts/<script> …`.

   | Job | Script |
   | --- | --- |
   | Evaluate an expression in the page; give it a secret with `--secret <NAME>` | `eval.mjs` |
   | Send Obsidian to the background and bring the same page back | `background.mjs` |
   | Start Obsidian again with a new page: start-up, memory, a fresh state | `relaunch.mjs` |
   | Print the vault folder; put files in the vault | `vault.mjs` |
   | Serve a folder of the Mac to the page while a command runs | `serve.mjs` |
   | Install a plugin build or the Resource Pack; put the old files back | `install.mjs` |

   Page templates for `eval.mjs`: `ios-ping.js`, `startup-time.js`, `worker-probe.js`. `cdp-watch.mjs` shows the console of Android Workers.
4. **Leave the vault as you found it.** Both phones have the vault `ReaderFloor` open, and other sessions use it. Run `install.mjs restore` for each build that you put in, in the same hold. When the hold ends first (exit 76), run the restore in your next hold. To leave another build there, tell the other sessions through rex first. Report what you left on the phones.

To set up a phone or an emulator, and for Workers, memory and start-up time, read [android.md](android.md) or [ios.md](ios.md). Before code depends on a platform fact (an API, the vault ID, storage, network, memory), read [android-platform.md](android-platform.md) and [ios-platform.md](ios-platform.md).

## Facts that no script holds

Seen on the Pixel 7a (Android 17, WebView 158) and the iPhone (iOS 18.6) with Obsidian 1.15.1 on 2026-12-11.

- In the background, the timers of the page stop. A 1 s interval had a gap of 120 s on the Pixel and 228 s on the iPhone. A WebSocket that died in the background reports `close 1006` only at the return. On the iPhone, a socket gave no close event for 3 min 49 s in the background; then the `error`, the `close 1006` and the change to `visible` came in the same millisecond.
- The first WebSocket open on the Pixel took 7 to 10 s in 3 of 4 samples. The iPhone opened in 1 s.
- `app.secretStorage` removes a secret with `deleteSecret(id)`. It has no `removeSecret`.
- A launch command that answers with a new pid started the app again. `pymobiledevice3 developer dvt launch` prints `Process launched with pid <n>`, and its default is `--kill-existing`.
- `uv` and `uvx` are not on PATH outside mise. Run pymobiledevice3 as `mise x uv@0.13.13 -- uv run --no-project --with pymobiledevice3==11.54.0 pymobiledevice3 …`.
- This pnpm refuses `pnpm -s device-slot …` with exit 2. Write `pnpm device-slot …`.
- usbmuxd can drop the iPhone while its USB device stays on the Mac, and it attaches the phone again only when the USB device appears anew. The cause is unknown. In each of the five drops of 2026-12-10 and 2026-12-11, adb lost the Pixel in the same window. In that state, `/Applications/Xcode.app/Contents/Developer/usr/bin/devicectl list devices` still shows the iPhone as connected, but pymobiledevice3 has no route.

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Hold the phone for the whole task | `device-slot`; each script exits 5 (`NO HOLD`) with no hold. A raw `pymobiledevice3` or `adb` call: prose only, as nothing stops it |
| Attach again an iPhone that usbmuxd dropped, with no cable | `device-slot run` after it gives the hold, and `repair` for a phone that no session holds: they re-enumerate its USB device with [`usb-reenumerate.c`](../../../packages/scripts/lib/usb-reenumerate.c), as a new plug does; `device-slot.test.ts` |
| Tell "not connected", "on the cable but dropped by usbmuxd" (with the time of the drop) and "reachable" apart | `linkProblem` and `readDropTimes` in `device-slot.ts`; `device-slot.test.ts` |
| Restart adb only when it lost an Android device | `repairAdb`: a restart re-enumerates each Android device, so it leaves adb running when adb lists them all |
| Bring Obsidian back with no restart | `background.mjs`: it launches with `--no-kill-existing` or the launcher intent, and exits 3 when the pid or the page's `timeOrigin` changed |
| Start Obsidian again only on purpose | `relaunch.mjs`, the only script that passes `--kill-existing` or `force-stop` |
| Put files in the folder of the open vault | `vault.mjs`: it reads the folder from the page, refuses another vault, and checks each size that the page reads |
| Serve files on a route that the phone reaches, and stop the server | `serve.mjs`: `adb reverse` to `127.0.0.1` on Android, the LAN address on the iPhone, both removed at the end |
| Keep the old build; install the Resource Pack, not enabled | `install.mjs` |
| Put a build only over the build that you found, never over the backup of another put | `install.mjs put`: it refuses when a backup is there, names its date, and names `restore` and `--replace-backup` |
| Tell what to do when the phone drops during the hold | Each script: one message that names `pnpm device-slot status` or `repair`, and exit 69 |
| Send a secret through a pipe, and keep it out of the output | `eval.mjs --secret`; it refuses code that holds the value |
| Run pymobiledevice3 through mise and uv | The scripts. Prose only for a manual `pmd` call in ios.md |
| Write `pnpm device-slot` | pnpm: exit 2 on `-s` |
| Tell the other sessions before you leave another build in `ReaderFloor` | Prose only: whether a build can stay is a judgment. `install.mjs` prints the reminder |
| Keep a secret out of `obsidian-cli.ts --code` on desktop | Prose only, in [obsidian-debug](../obsidian-debug/SKILL.md): the CLI cannot tell a secret from code |
