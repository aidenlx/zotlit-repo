---
name: obsidian-debug-mobile
description: Drive Obsidian on a phone, an iPad or an Android emulator from the Mac. Use to check the plugin on Android or iOS, to install a build or put files there, or to measure start-up time and memory.
---

# Obsidian on a phone

Each common job has one script in [`scripts/`](scripts/). Each script works on Android and iOS, finds the held phone by itself, and prints its contract and exit codes with `--help`: read it before the first use of a script. What this skill says of the iPhone is for the iPad too.

## Steps

1. **See who uses the phones.** Run `pnpm device-slot status`. Done when the phone you need is reachable. When it is not, its line names the cause and the repair: run `pnpm device-slot repair` when it names that, else report the cause to the owner and wait. Report a `Kept build` that is behind next.
2. **Hold the phone** for the whole job, from the first write to the last read. Put the job in one command, a shell script in `.scratch/` or `sh -c '…'`, and run it as `pnpm device-slot run --device pixel|iphone|ipad|emulator --wait 35m -- <command>`, in the background. The scripts find the phone only inside that command and the processes it starts. A run without `--measure` has a cap that `pnpm device-slot --help` names; give a measurement `--measure`. The run waits until the hold of another session ends. Add `--give-notice`, which cuts that hold, only when a person asks for the phone now ([Rules](reference.md#rules-of-the-device-tools)). An iPhone job starts on a fresh page ([ios.md](ios.md#start-each-job-on-a-fresh-page)).
3. **Write a check of more than one step as one script** with `connect()` of `live.mjs`. It has a call for each repeated step: a test vault, a simulated online library, builds, files, waits, touches, the soft keyboard and its keys, Back, what a person sees above the keyboard, screenshots, the screen, a new start. Take the calls you need, in any order ([the example](reference.md#one-script-for-many-steps)). The end of the hold cleans up. When a second check needs a step that has no call, add the call to `live.mjs`.

   For one step from the shell, use its command, from the repo root: `node .agents/skills/obsidian-debug-mobile/scripts/<script> …`.

   | Job | Script |
   | --- | --- |
   | Evaluate one expression in the page; give it a secret with `--secret <NAME>` | `eval.mjs` |
   | List and touch what is on the screen, native parts too | `screen.mjs` |
   | Send Obsidian to the background and bring the same page back | `background.mjs` |
   | Start Obsidian again with a new page: start-up, memory, a fresh state | `relaunch.mjs` |
   | Print the vault folder; put files in the vault | `vault.mjs` |
   | Make a disposable vault for the hold | `disposable-vault.mjs` |
   | Serve a folder of the Mac to the page while a command runs | `serve.mjs` |
   | Install a plugin build or a pack for the hold; keep it after the hold for a trial | `install.mjs` |

   Page templates for `eval.mjs`: `ios-ping.js`, `startup-time.js`, `worker-probe.js`. `cdp-watch.mjs` shows the console of Android Workers.

   Use the tap helper, `tap(<element>)` in `eval.mjs`, for each action that opens, focuses or moves a leaf. `revealLeaf` selects a tab and does not make its leaf active: to read what is on the screen, read the selected tab of each tab group, not `workspace.activeLeaf` ([Leaves and taps](reference.md#leaves-and-taps)). For a menu, a native button or a long press, use `screen.mjs tap` ([The native interface](reference.md#the-native-interface)).
4. **Leave the vault as you found it.** The devices have the vault `ReaderFloor` open, and other sessions use it. Vaults can share [one keychain](reference.md#one-keychain-for-all-vaults): start the id of each secret your test makes with `zotlit-test-`, and delete only these. A build that `install.mjs put` puts in lasts for its hold: the Device Slot puts the old files back when the hold ends. Only when the owner asks to try a build, leave it with `install.mjs keep --reason "<whose trial, and why>"`, and report it.

To set up a phone or an emulator, and for Workers, memory and start-up time, read [android.md](android.md) or [ios.md](ios.md). [reference.md](reference.md) holds the facts that no script holds and the rules of the device tools. Before code depends on a platform fact (an API, the vault ID, storage, network, memory), read [android-platform.md](android-platform.md) and [ios-platform.md](ios-platform.md).

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Hold the phone for the whole job, and reach it only from the command of the hold | `device-slot`; each script exits 5 (`NO HOLD`) with no hold, and in a process outside the command of the hold also with its token (`held-device.mjs`); `device-slot run` ends each process that the command left running, before the end of the hold, and `ios-phone.py`, which keeps the connection to the iPhone for all scripts of a hold, ends itself when the hold is over; `device-slot.test.ts`, `slot-run.test.ts`. A raw `pymobiledevice3` or `adb` call outside the command: prose only |
| A build lasts only for the hold that put it | The Device Slot runs [`handover.mjs`](scripts/handover.mjs) at the start of each hold of a phone and after its command, by each end (exit, 76, signal, evict, the takeover of a dead holder), before the phone is free: it puts back each put that is not kept, also of a hold that had no time for it; `device-slot.test.ts`, `slot-run.test.ts` |
| Leave the phone as the hold found it: airplane mode off, the Wi-Fi connected when it was, Obsidian answering, the tabs of the start, the direction and the size of the screen that `live.mjs` changed, Obsidian in front | `handover.mjs` at the end of each hold, and at the next start for a hold that could not finish its end: it repairs these states as its `--help` tells, and prints each one, or `NOT REPAIRED`; `device-slot.test.ts`. Prose only: a state that it does not read, such as the other system settings or the page's `localStorage` |
| Send a touch, a drag or a key only to Obsidian, and keep a drag out of the gesture zones of the system | `live.mjs`, also for `screen.mjs`: it asks the system before each input, and sends nothing when it refuses ([Touches and the system](reference.md#touches-and-the-system)); `system-zones.test.ts`, `live-touch.test.ts`. Prose only: a raw `adb shell input` or touch call of your own |
| Test in a disposable vault, which lasts only for its hold | `disposable-vault.mjs` and `vault()` of `live.mjs` make it, and `handover.mjs` removes it at the end of the hold, by each end, with the secrets that the test made. Only a vault with the marker is deleted; `device-slot.test.ts` |
| Put a build, a file or a simulated library of a script only in the test vault | `install()`, `put()` and `zotero()` of `live.mjs` refuse another vault |
| Delete only a secret that your test made | `phone.mjs`: the page refuses `deleteSecret` of another id. `handover.mjs`: the end of a hold prints `NOT REPAIRED` with the name of each lost secret; `device-slot.test.ts`. Prose only: [the ways round both](reference.md#one-keychain-for-all-vaults) |
| Leave a build after its hold only for a trial that the owner asked for | `install.mjs keep` records the owner and the reason; a later put stops on it and names both; `restore` needs `--end-keep`. Prose only: whether the trial is over |
| Send a secret through a pipe, and keep it out of the output | `eval.mjs --secret`; it refuses code that holds the value |
