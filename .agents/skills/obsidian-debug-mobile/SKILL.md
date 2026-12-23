---
name: obsidian-debug-mobile
description: Drive Obsidian on a phone, an iPad or an Android emulator from the Mac. Use to check the plugin on Android or iOS, to install a build or put files there, or to measure start-up time and memory.
---

# Obsidian on a phone

Each common job has one script in [`scripts/`](scripts/). Each script works on Android and iOS, finds the held phone by itself, and prints its contract and exit codes with `--help`: read it before the first use of a script. What this skill says of the iPhone is for the iPad too.

## Steps

1. **See who uses the phones.** Run `pnpm device-slot status`. Done when the phone you need is reachable. When it is not, its line names the cause and the repair: run `pnpm device-slot repair` when it names that, else report the cause to the owner and wait.
2. **Hold the phone** for the whole job, from the first write to the last read. Put the job in one command, a shell script in `.scratch/` or `sh -c '…'`, and run it as `pnpm device-slot run --device pixel|iphone|ipad|emulator --wait 10m -- <command>`. The scripts find the phone only inside that command and the processes that it starts. A run without `--measure` has a cap that `pnpm device-slot --help` names; give a measurement `--measure`. An iPhone job starts on a fresh page ([ios.md](ios.md#start-each-job-on-a-fresh-page)).
3. **Do each job with its script**, from the repo root: `node .agents/skills/obsidian-debug-mobile/scripts/<script> …`.

   | Job | Script |
   | --- | --- |
   | Evaluate one expression in the page; give it a secret with `--secret <NAME>` | `eval.mjs` |
   | List what is on the screen by name, and touch it: native menus and buttons, dialogs of the system, the content of the pages | `screen.mjs` |
   | Send Obsidian to the background and bring the same page back | `background.mjs` |
   | Start Obsidian again with a new page: start-up, memory, a fresh state | `relaunch.mjs` |
   | Print the vault folder; put files in the vault | `vault.mjs` |
   | Make a disposable vault for a test, and remove it | `disposable-vault.mjs` |
   | Serve a folder of the Mac to the page while a command runs | `serve.mjs` |
   | Install a plugin build or the Resource Pack for the hold; keep it after the hold for a trial | `install.mjs` |

   Page templates for `eval.mjs`: `ios-ping.js`, `startup-time.js`, `worker-probe.js`. `cdp-watch.mjs` shows the console of Android Workers.

   Use the tap helper, `tap(<element>)` in `eval.mjs`, for each action that opens, focuses or moves a leaf. `revealLeaf` selects a tab and does not make its leaf active: to read what is on the screen, read the selected tab of each tab group, not `workspace.activeLeaf` ([Leaves and taps](reference.md#leaves-and-taps)). For a menu, a native button or a long press, use `screen.mjs tap`: with the [native interface](reference.md#the-native-interface), a menu is not in the page, and the settings and the sidebars are in windows of their own.
4. **Leave the vault as you found it.** The devices have the vault `ReaderFloor` open, and other sessions use it. Before Obsidian 1.16, all vaults of a device use [one keychain](reference.md#one-keychain-for-all-vaults): start the id of each secret that your test makes with `zotlit-test-`, and delete only these. A build that `install.mjs put` puts in lasts for its hold: the Device Slot puts the old files back when the hold ends, so you run no restore. Only when the owner asks to try a build, leave it with `install.mjs keep --reason "<whose trial, and why>"`, and report it.

To set up a phone or an emulator, and for Workers, memory and start-up time, read [android.md](android.md) or [ios.md](ios.md). [reference.md](reference.md) holds the facts that no script holds and the rules of the device tools themselves: the emulator, usbmuxd, adb, restarts and routes. Before code depends on a platform fact (an API, the vault ID, storage, network, memory), read [android-platform.md](android-platform.md) and [ios-platform.md](ios-platform.md).

## Rules and what enforces them

| Rule | Enforced by |
| --- | --- |
| Hold the phone for the whole job, and reach it only from the command of the hold | `device-slot`; each script exits 5 (`NO HOLD`) with no hold, and in a process outside the command of the hold also with its token (`held-device.mjs`, `ios-eval.py`); `device-slot run` ends each process that the command left running, before the end of the hold; `device-slot.test.ts`, `slot-run.test.ts`. A raw `pymobiledevice3` or `adb` call outside the command: prose only |
| Give the phone back when the job is done | `device-slot run`: a hold without `--measure` ends at its cap after its admission; `device-slot.test.ts` |
| Put files in the folder of the open vault | `vault.mjs`: it reads the folder from the page, refuses another vault, and checks each size that the page reads |
| Keep the old build; install the Resource Pack, not enabled | `install.mjs` |
| A build lasts only for the hold that put it | The Device Slot runs [`handover.mjs`](scripts/handover.mjs) at the start of each hold of a phone and after its command, by each end (exit, 76, signal, evict, the takeover of a dead holder), before the phone is free: it puts back each put that is not kept, also of a hold that had no time for it; `device-slot.test.ts`, `slot-run.test.ts` |
| Leave the phone as the hold found it: airplane mode off, the Wi-Fi connected when it was, Obsidian answering, the tabs of the start | `handover.mjs` at the end of each hold, and at the next start for a hold that could not finish its end: it repairs these states as its `--help` tells, and prints each one, or `NOT REPAIRED`; `device-slot.test.ts`. Prose only: a state that it does not read, such as the other system settings or the page's `localStorage` |
| Hold only a phone that its owner offers for tests | `device-slot` holds only a phone that the list of phones for tests names (`pnpm device-slot --help` gives its path), refuses each other phone, also by its serial, and `status` reads nothing from it; `device-slot.test.ts`. Prose only: only the owner of a phone adds it to the list |
| Make and remove a disposable vault only with `disposable-vault.mjs` | It deletes only a vault with its marker; `device-slot.test.ts`. Prose only: clean-up code of your own |
| Delete only a secret that your test made | `phone.mjs`: the page refuses `deleteSecret` of another id. `handover.mjs`: the end of a hold prints `NOT REPAIRED` with the name of each lost secret; `device-slot.test.ts`. Prose only: [the ways round both](reference.md#one-keychain-for-all-vaults) |
| Put a plugin build only with `install.mjs` | `vault.mjs push` refuses a path in the plugins folder |
| Keep the data and the log of the plugin when the old build comes back | The restore in [`builds.mjs`](scripts/builds.mjs) touches only the files of the put |
| Leave a build after its hold only for a trial that the owner asked for | `install.mjs keep` records the owner and the reason; a later put stops on it and names both; `restore` needs `--end-keep`. Prose only: whether the trial is over |
| Tell what to do when the phone drops during the hold | Each script: one message that names `pnpm device-slot status` or `repair`, and exit 69 |
| Send a secret through a pipe, and keep it out of the output | `eval.mjs --secret`; it refuses code that holds the value |
