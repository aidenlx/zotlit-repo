# Android journey

`pnpm e2e:mobile src/mobile/<journey>.mobile.ts` runs an Android journey in Obsidian for Android on an emulator of this Mac. The journeys run on the Mac only, outside `pnpm e2e` and the nightly runs. The backend of the Account journey comes from the private zotlit-cloud repository.

## Before a run

1. Install the Android SDK and the `android-37.2` image as the [Android guide](../../../../.claude/skills/obsidian-debug-mobile/android.md) says.
2. For the Account journey, start the zotlit-cloud development servers on ports 8898 and 8897 as the Local development section of the zotlit-cloud guide says. For a database of the journey only, give both servers the address of that database.
3. For the Account journey, seed the development line and set `ZOTLIT_E2E_CLOUD_PASSWORD` to the password of its test account.
4. The cloud limits code sign-ins. Give the servers a local Redis of their own, and empty your local Redis between repeated runs.
5. Only the Account journey needs a server. Run another journey alone with `pnpm --filter @zotlit/e2e mobile src/mobile/<journey>.mobile.ts`. Like `pnpm e2e:mobile`, it builds the plugins with Turbo before Vitest starts.

Each journey file starts in a new vault: `fresh-vault.ts` clears the data of Obsidian, makes the vault and installs the plugins. So a file needs no clean-up for the next one, and its result is the same in each order. To run the files in another order, add `--sequence.shuffle.files --sequence.seed=<number>`.

A run takes the Emulator Slot of `pnpm device-slot` before it boots the emulator, so it waits in one queue with the hand holds of `pnpm device-slot run --device emulator`. A walk session holds the same slot. A run inside a hand hold fails, because the emulator is that holder's. A run boots the emulator from the Ready Snapshot, which holds Obsidian, the Chrome set-up and a network block on the Google apps that update themselves (`OFFLINE_PACKAGES`). The first run after a new APK, emulator, system image or `READY_RECIPE` (in `packages/scripts/lib/android-emulator.ts`) makes the snapshot in an AVD of its own, so the snapshot of another worktree stays. With the `android-36` image, this took 45 to 166 s on this Mac (more under a high load), and each other run booted from it in about 3 s.

## Walk on Android

`mise run walk start --android` runs on the emulator of this Mac. `src/mobile/walk.mobile.ts` is skipped unless `ZOTLIT_E2E_WALK` is set. It prepares the vault with `online-library.ts`, the same preparation as the Open journey, and serves the walk session until `mise run walk stop`.

A journey replays the step lines of a walk with `import { androidWalk as walk } from "./android-walk.ts"` and `import { useCdpPort } from "#walk/walk.ts"`. Call `useCdpPort(webViewPort)` before the steps. Read the vault id with `inObsidian(({ app }) => app.appId)` and import `* as m from "@zotlit/plugin-messages/messages.ts"`; set `const run = { vaultId, m }` so pasted lines that use `run.m...` work. Clear the port with `useCdpPort(undefined)` in `finally`. The Emulator Slot Lease uses `SILENCE_LIMIT_MS.e2e`; each walk request renews it.

## What blocks a device run

- **Custom Tab.** Read the top activity and the activity starts with adb (`dumpsys`, `logcat`). Read and click the pages of the Custom Tab through Chrome's DevTools socket `chrome_devtools_remote`, because UIAutomator reads Chrome's view tree, which changes with each Chrome update.
- **Chrome first run.** Write `/data/local/tmp/chrome-command-line` and set Chrome as the persistent debug app before the first `Browser.open`. Then the Custom Tab opens directly.
- **Deep links.** Chrome follows the cloud's redirect to `obsidian://` with no tap and closes the tab. To send a link by hand, use `adb shell am start` without `-W`, which can wait with no end.
- **Closing the in-app browser.** On Android, `Browser.close()` of Capacitor after the Custom Tab is gone sends the page address to Chrome again, or leaves a `BrowserControllerActivity` that stops the next open ([capacitor-plugins#2610](https://github.com/ionic-team/capacitor-plugins/issues/2610)). The journey requires exactly one account page sent by Obsidian, one Custom Tab and one `obsidian://` link for each sign-in and each sign-out, and reads them after a later network step, because a repeated link comes after the first one. A close shows as a start of `BrowserControllerActivity` with extras. With an open about 150 ms after Back on the code page, 3 of 13 runs got no Custom Tab, and in 2 runs a `browserFinished` came after the open, so the plugin sent no close after Allow. The journey waits until `BrowserControllerActivity` leaves the task before the second "Open sign-in page".
- **WebView stall.** When the Custom Tab is on top, Obsidian's WebView answers for about 60 s, and then Android stops it. Each step reads the WebView early, every adb and CDP call has a time limit, and the return to Obsidian restores the WebView.
- **Plugin file.** The page fetches the plugin file with `fetch`, because `requestUrl` crashes Obsidian with a file of about 20 MB.
- **CI.** Only an x64 Linux runner with KVM gives acceleration: give the runner user access to `/dev/kvm`, and install the emulator and the `x86_64` image with `sdkmanager`. This is read from the GitHub documents and not measured.

## Stays manual

The iPhone, the real GitHub and Google consent, and a passkey in the Custom Tab stay hand tests. A kill, Cancel, a cold start and a second vault are later steps of this journey.
