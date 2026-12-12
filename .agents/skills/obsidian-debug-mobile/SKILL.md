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
2. **Hold the phone** for the whole job, from the first write to the last read. Put the job in one command, a shell script in `.scratch/` or `sh -c '…'`, and run it as `pnpm device-slot run --device pixel|iphone|emulator --wait 10m -- <command>`. The scripts find the phone only inside that command and the processes that it starts. A run without `--measure` has a cap that `pnpm device-slot --help` names; give a measurement `--measure`.
3. **Do each job with its script**, from the repo root: `node .agents/skills/obsidian-debug-mobile/scripts/<script> …`.

   | Job | Script |
   | --- | --- |
   | Evaluate an expression in the page; give it a secret with `--secret <NAME>` | `eval.mjs` |
   | Send Obsidian to the background and bring the same page back | `background.mjs` |
   | Start Obsidian again with a new page: start-up, memory, a fresh state | `relaunch.mjs` |
   | Print the vault folder; put files in the vault | `vault.mjs` |
   | Serve a folder of the Mac to the page while a command runs | `serve.mjs` |
   | Install a plugin build or the Resource Pack for the hold; keep it after the hold for a trial | `install.mjs` |

   Page templates for `eval.mjs`: `ios-ping.js`, `startup-time.js`, `worker-probe.js`. `cdp-watch.mjs` shows the console of Android Workers.
4. **Leave the vault as you found it.** Both phones have the vault `ReaderFloor` open, and other sessions use it. A build that `install.mjs put` puts in lasts for its hold: the Device Slot puts the old files back when the hold ends, so you run no restore. Only when the owner asks to try a build, leave it with `install.mjs keep --reason "<whose trial, and why>"`, and report it.

To set up a phone or an emulator, and for Workers, memory and start-up time, read [android.md](android.md) or [ios.md](ios.md). Before code depends on a platform fact (an API, the vault ID, storage, network, memory), read [android-platform.md](android-platform.md) and [ios-platform.md](ios-platform.md).

## Facts that no script holds

Seen on the Pixel 7a (Android 17, WebView 158) and the iPhone (iOS 18.6) with Obsidian 1.15.1 on 2026-12-11.

- In the background, the timers of the page stop. A 1 s interval had a gap of 120 s on the Pixel and 228 s on the iPhone. A WebSocket that died in the background reports `close 1006` only at the return. On the iPhone, a socket gave no close event for 3 min 49 s in the background; then the `error`, the `close 1006` and the change to `visible` came in the same millisecond.
- The first WebSocket open on the Pixel took 7 to 10 s in 3 of 4 samples. The iPhone opened in 1 s.
- `app.secretStorage` removes a secret with `deleteSecret(id)`. It has no `removeSecret`.
- This pnpm refuses `pnpm -s device-slot …` with exit 2. Write `pnpm device-slot …`.

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Hold the phone for the whole job, and reach it only from the command of the hold | `device-slot`; each script exits 5 (`NO HOLD`) with no hold, and in a process outside the command of the hold also with its token (`held-device.mjs`, `ios-eval.py`), so no call outlives the end of its hold; `device-slot.test.ts`. A raw `pymobiledevice3` or `adb` call: prose only, as nothing stops it |
| Give the phone back when the job is done | `device-slot run`: a hold without `--measure` ends at its cap after its admission; `device-slot.test.ts` |
| An Android emulator of a ZotLit AVD runs only while a holder of the device slot has recorded it: `pnpm e2e:mobile`, or by hand `pnpm device-slot run --device emulator -- <command>` | The Memory Guard sends SIGTERM to each qemu-system process of a ZotLit AVD with no valid record, 60 s after its start (zotlit-repo#1178, key `endStrayEmulators`); mobile-setup and the device slot stop the emulator and remove the record at the end of the run and on SIGTERM, SIGINT and SIGHUP |
| Attach again an iPhone that usbmuxd dropped, with no cable | `device-slot run` after it gives the hold, and `repair` for a phone that no session holds: they re-enumerate its USB device with [`usb-reenumerate.c`](../../../packages/scripts/lib/usb-reenumerate.c), as a new plug does; `device-slot.test.ts` |
| Tell "not connected", "on the cable but dropped by usbmuxd" (with the time of the drop) and "reachable" apart | `linkProblem` and `readDropTimes` in `device-slot.ts`; `device-slot.test.ts` |
| Restart adb only when it lost an Android device | `repairAdb`: a restart re-enumerates each Android device, so it leaves adb running when adb lists them all |
| Bring Obsidian back with no restart | `background.mjs`: it launches with `--no-kill-existing` or the launcher intent, and exits 3 when the pid or the page's `timeOrigin` changed |
| Start Obsidian again only on purpose | `startObsidianAgain` in `phone.mjs`, the only code that passes `--kill-existing` or `force-stop`; `relaunch.mjs` calls it, and `handover.mjs` at the end of a hold whose page answered at its start and does not answer now |
| Put files in the folder of the open vault | `vault.mjs`: it reads the folder from the page, refuses another vault, and checks each size that the page reads |
| Serve files on a route that the phone reaches, and stop the server | `serve.mjs`: `adb reverse` to `127.0.0.1` on Android, the LAN address on the iPhone, both removed at the end |
| Keep the old build; install the Resource Pack, not enabled | `install.mjs` |
| A build lasts only for the hold that put it | The Device Slot runs [`handover.mjs`](scripts/handover.mjs) at the start of each hold of a phone and after its command, by each end (exit, 76, signal), before the phone is free: it puts back each put that is not kept, and the start does it for a hold that ended with no time for it; `device-slot.test.ts`, `slot-run.test.ts` |
| Leave the phone as the hold found it: airplane mode off, the Wi-Fi connected when it was, Obsidian answering, the tabs of the start | `handover.mjs` at the end of each hold, and at the next start for a hold that could not finish its end: it turns airplane mode off, waits for the Wi-Fi, starts Obsidian again, opens the tabs of the start again, and prints each state that it found and repaired, and `NOT REPAIRED` for one that it could not repair; `device-slot.test.ts`. Prose only: a state that it does not read, such as the other system settings or the page's `localStorage` |
| Hold only a phone that its owner offers for tests | `device-slot` holds only a phone that the list of phones for tests names (`pnpm device-slot --help` gives its path), refuses each other phone, also by its serial, and `status` reads nothing from it; the names of the list tell two phones of one model apart; `device-slot.test.ts`. Prose only: only the owner of a phone adds it to the list |
| Reach the held iPhone, not the first one that usbmuxd lists | A hold of an iPhone sets `PYMOBILEDEVICE3_UDID`, so a `pymobiledevice3` call with no `--udid` in the command reaches it; the scripts also pass `--udid` |
| Put a plugin build only with `install.mjs` | `vault.mjs push` refuses a path in the plugins folder |
| Keep the data and the log of the plugin when the old build comes back | The restore in [`builds.mjs`](scripts/builds.mjs) touches only the files of the put |
| Leave a build after its hold only for a trial that the owner asked for | `install.mjs keep` records the owner and the reason; a later put stops on it and names both; `restore` needs `--end-keep`. Prose only: whether the trial is over |
| Tell what to do when the phone drops during the hold | Each script: one message that names `pnpm device-slot status` or `repair`, and exit 69 |
| Send a secret through a pipe, and keep it out of the output | `eval.mjs --secret`; it refuses code that holds the value |
| Run pymobiledevice3 through mise and uv | The scripts. Prose only for a manual `pmd` call in ios.md |
| Write `pnpm device-slot` | pnpm: exit 2 on `-s` |
| Keep a secret out of `obsidian-cli.ts --code` on desktop | Prose only, in [obsidian-debug](../obsidian-debug/SKILL.md): the CLI cannot tell a secret from code |
