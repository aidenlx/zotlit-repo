# Obsidian on Android

The Mac drives Obsidian's WebView over adb and the Chrome DevTools Protocol, on an emulator or a USB device. Scripts in [`scripts/`](scripts/) do the evaluation. For a USB device, start at [A USB device](#a-usb-device).

**Hold the device first.** Every session on this Mac shares the phones and the running emulators, and each runs one Obsidian. Take its Device Slot for the whole task, from the first write to the last read, as `pnpm device-slot --help` tells, and run each command below inside that hold. Outside the `run` command, pass `-s <serial>` to every adb call. Restart adb only with `pnpm device-slot repair`.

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
sdkmanager platform-tools emulator 'system-images;android-36;google_apis;arm64-v8a'
printf 'no\n' | avdmanager create avd -n ZotLitAndroid36 -k 'system-images;android-36;google_apis;arm64-v8a'
```

The AVD lands in `~/.android/avd`. Check first whether `avdmanager list avd` already lists it.

## Choose the image by WebView version

Each system image ships one WebView, and that version is what the emulator tests. To test a WebView version, use the image that ships it:

| Image (`google_apis;arm64-v8a`) | Stock WebView | AVD |
| --- | --- | --- |
| `android-35` | 124 | `ZotLitAndroid` |
| `android-36` | 133.0.6943.137 | `ZotLitAndroid36` |
| `android-37.0` | 145 | |
| `android-37.2` | 149 | |

The Mobile floor's Android WebView (`rg -n -A3 mobileFloor --glob package.json` finds it) is a version with an image here, so `android-36` tests at the floor and `android-35` tests below it. Test OPFS files at the floor on the stock WebView of `android-36`: a sideloaded WebView older than 133.0.6943.84 refuses them ([Storage in android-platform.md](android-platform.md#storage-opfs)). Read the version on the booted device (`adb shell dumpsys webviewupdate`) and add a new image to the table when you install one.

An image takes several GB. Check free disk before `sdkmanager` (`df -h ~`); an emulator that starts on a full disk fails to boot. When an AVD has no more use, remove it and its image: `avdmanager delete avd -n <name>`, then `sdkmanager --uninstall 'system-images;<api>;google_apis;arm64-v8a'`.

## Boot and install

1. Start the emulator in the background and keep it running:
   `emulator -avd <avd> -no-window -no-audio -no-snapshot -memory 2560 -gpu swiftshader_indirect -no-metrics -port <even port>`. Give each running emulator its own port, so its serial is fixed (`-port 5560` gives `emulator-5560`).
   If a sandboxed launch exits with signal 4 before boot, run it with access to Hypervisor.framework outside the command sandbox (`emulator -accel-check`).
2. Wait for boot: `adb wait-for-device`, then until `adb shell getprop sys.boot_completed` prints `1`. With several devices, pass `-s <serial>` from `adb devices -l` to every adb call.
3. Install the official APK: `gh release download -R obsidianmd/obsidian-releases --pattern '*.apk'`, then `adb install -r <apk>`. Record `adb shell getprop ro.build.version.release`, the WebView version from `adb shell dumpsys webviewupdate` and the Obsidian version (`adb shell dumpsys package md.obsidian | grep versionName`); an emulator can hold a different Obsidian version than the APK you downloaded. Report all three beside every result.

## A USB device

The owner does what only a hand can do: settings on the phone, a prompt, the unlock. The Mac needs only `adb` (`brew install --cask android-platform-tools`), not the emulator's SDK.

1. **Prepare the phone (owner, once).** Settings → About phone → tap Build number 7 times. Then Settings → System → Developer options → turn on USB debugging and Stay awake, which keeps the screen on while the cable is in. Install Obsidian from the Play Store.
2. **Authorize.** Connect the cable. `adb devices -l` lists the serial as `unauthorized` until the owner accepts "Allow USB debugging?" with "Always allow from this computer". Continue when it reads `device`.
3. **Keep Obsidian in front.** The WebView pauses when the screen locks or Obsidian leaves the foreground, and CDP calls end with `TIMEOUT`. Then ask the owner to unlock and bring Obsidian forward.
4. **Give Obsidian a vault folder.** Obsidian opens only folders it holds file access for, and the auto-mode classifier refuses an `adb shell appops` grant. Have the owner create a vault in `Documents` through the app, which grants the access. Then `adb push <local vault>/. /sdcard/Documents/<vault>/` and reload with `app.commands.executeCommandById("app:reload")`. The PID stays the same across that reload.
5. **Attach** as below, and report the device model beside the three versions.

Read the screen with `adb exec-out screencap -p > .scratch/<task>/screen.png`, then open the PNG: it shows the settings modal, native dialogs and states that the page DOM hides.

## Attach

1. Start Obsidian when `adb shell pidof md.obsidian` prints nothing: `adb shell am start -W -n md.obsidian/.MainActivity`.
2. Evaluate a file or stdin with [`scripts/cdp-eval.mjs`](scripts/cdp-eval.mjs) (`node .agents/skills/obsidian-debug-mobile/scripts/cdp-eval.mjs <file|-> [seconds]`). It awaits a returned promise and prints the value or `ERROR <exceptionDetails>`.
3. A fresh install opens on onboarding, and the WebView is already attachable there. Create a disposable vault by clicking through it in the page: "Create a vault" → "Continue without sync" → set the name input (dispatch an `input` event) → click "App storage" → "Create a vault". Then confirm `app.vault.getName()`. With a vault already open, `app.openVaultChooser()` reloads the page to "Manage vaults": attach again, click "Create new vault", and continue as above.

## Move files and run a plugin build

The emulator reaches the Mac's LAN address and the Mac's loopback at `10.0.2.2`. Serve the files with `python3 -m http.server 8765 --bind 127.0.0.1`, fetch them in the page with the global `requestUrl`, and write them with `app.vault.adapter.writeBinary`. For a device, bind the LAN address in place of `127.0.0.1`; the macOS firewall asks once to let the server accept incoming connections, and the owner answers it. Android's `requestUrl` base64-encodes the whole body in Java, so a large file, such as a development `main.js`, crashes Obsidian with `OutOfMemoryError`: [Network in android-platform.md](android-platform.md#network) has the sizes. Fetch a large file with the page's `fetch` from a server that sends `Access-Control-Allow-Origin: *`. On a Pixel 7a with WebView 158 and Obsidian 1.15.1 on the Mac's Wi-Fi, a plain `http://` server at the Mac's LAN address answered `fetch` and `requestUrl` from the page by 2026-11-30. On 2026-12-11 the same phone, with Android 17, failed to connect to the Mac's LAN address (`ConnectException` in about 20 ms; the cause was not examined), while `http://localhost` through `adb reverse` ([Network in android-platform.md](android-platform.md#network)) answered. Install and enable a plugin build as in [ios.md](ios.md) ("Run a plugin build").

## Workers and errors

pdf.js and other libraries run in Blob-URL Workers, whose console the page never sees. [`scripts/cdp-watch.mjs`](scripts/cdp-watch.mjs) evaluates a file and prints the exceptions and console output of the page (`P`) and of every Worker (`W`). Old page entries come first; read the `W` lines and the entries after your action.

When a plugin fails to load with a `SyntaxError`, the WebView cannot parse a syntax of `main.js`. Send the file text to `Runtime.compileScript` (`persistScript: false`); its `exceptionDetails` give the line and column, and the code there names the syntax.

A view's own state is the source of truth for a load: a Reader can resolve `whenReady()` with a failed document, so read `reader.state.get().status` and `failure`.

## Start-up time and memory

- **Start-up:** relaunch from the Mac (`adb shell am force-stop md.obsidian`, then `am start -W -n md.obsidian/.MainActivity`), and read the breakdown with [`scripts/startup-time.js`](scripts/startup-time.js). Emulator times run on a software GPU; compare them with each other, not with a device.
- **Memory:** the page runs in the WebView renderer process, not in `md.obsidian`. Find it with `adb shell ps -A | grep sandboxed_process` and read `adb shell dumpsys meminfo <pid>` (TOTAL PSS / RSS). `performance.memory` gives the JS heap only.

## Clean up

Remove the forwards that you made, stop the file server and an emulator that you started (`adb -s <serial> emu kill`), and end the hold. Keep the global SDK and AVD for the next run. Report the target (emulator or device), the Android and WebView versions, and the results.