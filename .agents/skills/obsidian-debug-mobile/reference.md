# Obsidian on a phone: reference

[SKILL.md](SKILL.md) holds the steps and the rules that each job needs. This file holds the platform facts that no script holds, and the rules of the device tools themselves.

## Facts that no script holds

Seen on the Pixel 7a (Android 17, WebView 158) and the iPhone (iOS 18.6) with Obsidian 1.15.1 on 2026-12-11.

- In the background, the timers of the page stop. A 1 s interval had a gap of 120 s on the Pixel and 228 s on the iPhone. A WebSocket that died in the background reports `close 1006` only at the return. On the iPhone, a socket gave no close event for 3 min 49 s in the background; then the `error`, the `close 1006` and the change to `visible` came in the same millisecond.
- The first WebSocket open on the Pixel took 7 to 10 s in 3 of 4 samples. The iPhone opened in 1 s.
- `app.secretStorage` removes a secret with `deleteSecret(id)`. It has no `removeSecret`.
- This pnpm refuses `pnpm -s device-slot …` with exit 2. Write `pnpm device-slot …`.

## Rules of the device tools

| Rule | Enforced by |
| --- | --- |
| An Android emulator of a ZotLit AVD runs only while a holder of the device slot has recorded it: `pnpm e2e:mobile`, or by hand `pnpm device-slot run --device emulator -- <command>` | The Memory Guard sends SIGTERM to each qemu-system process of a ZotLit AVD with no valid record, 60 s after its start (zotlit-repo#1178, key `endStrayEmulators`); mobile-setup and the device slot stop the emulator and remove the record at the end of the run and on SIGTERM, SIGINT and SIGHUP |
| Attach again an iPhone that usbmuxd dropped, with no cable | `device-slot run` after it gives the hold, and `repair` for a phone that no session holds: they re-enumerate its USB device with [`usb-reenumerate.c`](../../../packages/scripts/lib/usb-reenumerate.c), as a new plug does; `device-slot.test.ts` |
| Tell "not connected", "on the cable but dropped by usbmuxd" (with the time of the drop) and "reachable" apart | `linkProblem` and `readDropTimes` in `device-slot.ts`; `device-slot.test.ts` |
| Restart adb only when it lost an Android device | `repairAdb`: a restart re-enumerates each Android device, so it leaves adb running when adb lists them all |
| Bring Obsidian back with no restart | `background.mjs`: it launches with `--no-kill-existing` or the launcher intent, and exits 3 when the pid or the page's `timeOrigin` changed |
| Start Obsidian again only on purpose | `startObsidianAgain` in `phone.mjs`, the only code that passes `--kill-existing` or `force-stop`; `relaunch.mjs` calls it, and `handover.mjs` at the end of a hold whose page answered at its start and does not answer now |
| Serve files on a route that the phone reaches, and stop the server | `serve.mjs`: `adb reverse` to `127.0.0.1` on Android, the LAN address on the iPhone, both removed at the end |
| Reach the held iPhone, not the first one that usbmuxd lists | A hold of an iPhone sets `PYMOBILEDEVICE3_UDID`, so a `pymobiledevice3` call with no `--udid` in the command reaches it; the scripts also pass `--udid` |
| Run pymobiledevice3 through mise and uv | The scripts. Prose only for a manual `pmd` call in ios.md |
| Write `pnpm device-slot` | pnpm: exit 2 on `-s` |
| Keep a secret out of `obsidian-cli.ts --code` on desktop | Prose only, in [obsidian-debug](../obsidian-debug/SKILL.md): the CLI cannot tell a secret from code |
