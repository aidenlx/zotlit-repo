# Obsidian on Android

The Mac drives Obsidian's WebView over adb and the Chrome DevTools Protocol, on an emulator or a USB device. The scripts of [SKILL.md](SKILL.md) do the common jobs on both. For a USB device, start at [A USB device](#a-usb-device).

**Hold the device first**, as [SKILL.md](SKILL.md) tells. Outside the `run` command, pass `-s <serial>` to every adb call. Restart adb only with `pnpm device-slot repair`.

Before you design or debug against a platform fact (the vault ID, storage), read [android-platform.md](android-platform.md): the Android WebView differs from the desktop renderer and from iOS.

## Tools, installed globally

The SDK, the JDK and the AVD live in the standard global places, so every worktree shares one install:

```sh
brew install openjdk@21
brew install --cask android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
yes | sdkmanager --licenses
sdkmanager platform-tools emulator 'system-images;android-37.2;google_apis;arm64-v8a'
```

The device slot creates an AVD `ZotLitE2E36-<key>` of this image in `~/.android/avd` for each Ready Snapshot, about 4 GB each. When it creates one, it removes each of these AVDs that no run used for 14 days.

## Choose the image by WebView version

Each system image ships one WebView, and that version is what the emulator tests. To test a WebView version, use the image that ships it:

| Image (`google_apis;arm64-v8a`) | Stock WebView | AVD |
| --- | --- | --- |
| `android-35` | 124 | `ZotLitAndroid` |
| `android-36` | 133.0.6943.137 | `ZotLitAndroid36` |
| `android-37.0` | 145 | |
| `android-37.2` | 149 | |

The Mobile floor's Android WebView (`rg -n -A3 mobileFloor --glob package.json` finds it) is a version with an image here, so `android-37.2` tests at the floor, and the others test below it, where ZotLit shows only the notice to update. Use the stock WebView of an image: a sideloaded one older than 133.0.6943.84 refuses OPFS files ([Storage in android-platform.md](android-platform.md#storage-opfs)). Read the version on the booted device (`adb shell dumpsys webviewupdate`) and add a new image to the table when you install one.

An image takes several GB. Check free disk before `sdkmanager` (`df -h ~`); an emulator that starts on a full disk fails to boot. When an AVD has no more use, remove it and its image: `avdmanager delete avd -n <name>`, then `sdkmanager --uninstall 'system-images;<api>;google_apis;arm64-v8a'`. An AVD `ZotLitE2E36-<key>` of a worktree from before `android-37.2` needs the image `android-36`, so keep that image until no worktree uses it.

## Boot and install

1. Run the job inside a hold of the emulator: `pnpm device-slot run --device emulator -- <command>`. The hold passes the Memory Gate, boots the AVD of the current Ready Snapshot as `emulator-5570` with the pinned Obsidian installed, runs the command, and stops the emulator at its end. `pnpm device-slot --help` has the limits and the exit codes. pnpm e2e:mobile takes the same slot, so the two wait in one queue.
   If the boot ends with signal 4 in a sandboxed shell, run the command with access to Hypervisor.framework outside the command sandbox (`emulator -accel-check`).
2. Record `adb shell getprop ro.build.version.release`, the WebView version from `adb shell dumpsys webviewupdate` and the Obsidian version (`adb shell dumpsys package md.obsidian | grep versionName`). Report all three beside every result.

## A USB device

The owner does what only a hand can do: settings on the phone, a prompt, the unlock. The Mac needs only `adb` (`brew install --cask android-platform-tools`), not the emulator's SDK.

1. **Prepare the phone (owner, once).** Settings → About phone → tap Build number 7 times. Then Settings → System → Developer options → turn on USB debugging and Stay awake, which keeps the screen on while the cable is in. Install Obsidian from the Play Store.
2. **Authorize.** Connect the cable. `adb devices -l` lists the serial as `unauthorized` until the owner accepts "Allow USB debugging?" with "Always allow from this computer". Continue when it reads `device`.
3. **Keep Obsidian in front.** The WebView pauses when the screen locks or Obsidian leaves the foreground, and CDP calls end with `TIMEOUT`. Then ask the owner to unlock and bring Obsidian forward.
4. **Give Obsidian a vault folder.** Obsidian opens only folders it holds file access for, and the auto-mode classifier refuses an `adb shell appops` grant. Have the owner create a vault through the app, which grants the access. Put the files in it with `vault.mjs push`, which reads the folder from the page: a vault in app storage is under `/sdcard/Android/data/md.obsidian/files/`, not under `/sdcard/Documents/`. Then reload with `app.commands.executeCommandById("app:reload")`. The PID stays the same across that reload.
5. **Attach** as below, and report the device model beside the three versions.

Read the screen with `adb exec-out screencap -p > .scratch/<task>/screen.png`, then open the PNG: it shows the settings modal, native dialogs and states that the page DOM hides.

## Attach

1. Start Obsidian when `adb shell pidof md.obsidian` prints nothing: `relaunch.mjs`.
2. Evaluate a file or stdin with `eval.mjs`. It awaits a returned promise and prints the value or `ERROR <exceptionDetails>`.
3. For a disposable vault, run `disposable-vault.mjs make`, and `disposable-vault.mjs remove` at the end. A fresh install opens on onboarding and has no home vault: create one by clicking through the onboarding in the page ("Create a vault" → "Continue without sync" → set the name input and dispatch an `input` event → "App storage" → "Create a vault"), then confirm `app.vault.getName()`.

## Move files

`vault.mjs push` puts files in the vault, `serve.mjs` serves a folder to the page, and `install.mjs` installs a plugin build. All three reach the phone through `adb reverse` and a server on `127.0.0.1`, because the route to the Mac's LAN address changed: on 2026-11-30 the Pixel 7a (WebView 158, Obsidian 1.15.1, on the Mac's Wi-Fi) reached a plain `http://` server at the Mac's LAN address with `fetch` and `requestUrl`; on 2026-12-11 the same phone, with Android 17, failed to connect to that address (`ConnectException` in about 20 ms; the cause was not examined), while `adb reverse` answered. The emulator reaches the Mac's LAN address, and the Mac's loopback at `10.0.2.2`. The scripts use `adb push` on Android, not `requestUrl`. In page code of your own, note that Android's `requestUrl` base64-encodes the whole body in Java, so a large file, such as a development `main.js`, crashes Obsidian with `OutOfMemoryError`: [Network in android-platform.md](android-platform.md#network) has the sizes. In page code, fetch a large file with the page's `fetch`; `serve.mjs` sends `Access-Control-Allow-Origin: *`.

## Workers and errors

pdf.js and other libraries run in Blob-URL Workers, whose console the page never sees. [`scripts/cdp-watch.mjs`](scripts/cdp-watch.mjs) evaluates a file and prints the exceptions and console output of the page (`P`) and of every Worker (`W`). Old page entries come first; read the `W` lines and the entries after your action.

When a plugin fails to load with a `SyntaxError`, the WebView cannot parse a syntax of `main.js`. Send the file text to `Runtime.compileScript` (`persistScript: false`); its `exceptionDetails` give the line and column, and the code there names the syntax.

A view's own state is the source of truth for a load: a Reader can resolve `whenReady()` with a failed document, so read `reader.state.get().status` and `failure`.

## Start-up time and memory

- **Start-up:** `relaunch.mjs`, then read the breakdown with [`scripts/startup-time.js`](scripts/startup-time.js). Emulator times run on a software GPU; compare them with each other, not with a device.
- **Memory:** the page runs in the WebView renderer process, not in `md.obsidian`. Take the youngest renderer of the WebView: of the `com.google.android.webview:sandboxed_process` lines in `adb shell ps -A -o PID,ETIME,NAME`, the one with the shortest elapsed time. Chrome has `sandboxed_process` lines too, the renderer of the start before can stay after a relaunch, and after a pid wrap an old renderer can have the highest pid (#1220). Read `adb shell dumpsys meminfo <pid>` (TOTAL PSS / RSS). `performance.memory` gives the JS heap only.
- **A series of opens:** at each start, Obsidian opens the tabs of its saved layout, so a tab of the book from the sample before loads the book before your open. Before each relaunch, close the tab of the book and run `await app.workspace.requestSaveLayout.run()`, or move the book out of the vault until Obsidian has started.

## Clean up

Remove the forwards that you made and end the hold; the end of the hold stops the emulator. The scripts remove their own forwards and servers. Keep the global SDK and AVD for the next run. Report the target (emulator or device), the Android and WebView versions, and the results.
