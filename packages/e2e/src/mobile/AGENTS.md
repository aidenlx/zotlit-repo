# Android journey

`pnpm e2e:mobile` runs the Android journeys in Obsidian for Android on an emulator of this Mac: the Account journey against the zotlit-cloud development servers, and the Open journey (`open-attachment.mobile.ts`) against the stand-in of `@zotlit/cloud-testing` and a fake Zotero Web API, both started in the Vitest process and reached through `adb reverse`. The command builds the development builds of ZotLit and ZotLit Reader, starts its own AVD `ZotLitE2E36` as `emulator-5570` with wiped data, installs the Obsidian APK of `OBSIDIAN_VERSION` after a check of its sha256, and drives Obsidian and Chrome through their DevTools sockets. The journey runs on the Mac only, outside `pnpm e2e` and the nightly runs, because its backend comes from the private zotlit-cloud repository.

## Before a run

1. Install the Android SDK and the `android-36` image as the [Android guide](../../../../.claude/skills/obsidian-debug/android.md) says. The setup reads `ANDROID_HOME` and `JAVA_HOME` and uses the Homebrew paths when they are not set.
2. For the Account journey, start the zotlit-cloud development servers on ports 8898 and 8897 as the Local development section of the zotlit-cloud guide says. For a database of the journey only, give both servers the address of that database.
3. For the Account journey, seed the development line and set `ZOTLIT_E2E_CLOUD_PASSWORD` to the password of its test account. The journey signs in as `oauth-suite@zotlit.test`.
4. The cloud limits code sign-ins. Give the servers a local Redis of their own, and empty your local Redis between repeated runs.
5. The Open journey needs no server of its own. Run it alone with `pnpm --filter @zotlit/e2e mobile src/mobile/open-attachment.mobile.ts` after the build step of `pnpm e2e:mobile`.

A second run while the emulator runs stops with "another Mobile run holds the emulator". Every adb call names `emulator-5570`, and the teardown removes only the forwards and reverses of that emulator. The evidence directory holds `android.json` with the Android, WebView, Chrome and Obsidian versions, the screenshots and `emulator.log`, and `logcat.txt` after a failure. The journey removes the query of each link from `logcat.txt`. The setup fails when the WebView major is not the Mobile floor.

## What blocks a device run

- **Custom Tab.** Read the top activity and the activity starts with adb (`dumpsys`, `logcat`). Read and click the pages of the Custom Tab through Chrome's DevTools socket `chrome_devtools_remote`, because UIAutomator reads Chrome's view tree, which changes with each Chrome update.
- **Chrome first run.** Write `/data/local/tmp/chrome-command-line` and set Chrome as the persistent debug app before the first `Browser.open`. Then the Custom Tab opens directly.
- **Deep links.** Chrome follows the cloud's redirect to `obsidian://` with no tap and closes the tab. To send a link by hand, use `adb shell am start` without `-W`, which can wait with no end.
- **Closing the in-app browser.** On Android, `Browser.close()` of Capacitor after the Custom Tab is gone sends the page address to Chrome again, or leaves a `BrowserControllerActivity` that stops the next open ([capacitor-plugins#2610](https://github.com/ionic-team/capacitor-plugins/issues/2610)). The plugin sends no close after an `obsidian://` link or a Back press. The journey requires exactly one account page sent by Obsidian, one Custom Tab and one `obsidian://` link for each sign-in and each sign-out, and reads them after a later network step, because a repeated link comes after the first one. A close shows as a start of `BrowserControllerActivity` with extras. With an open about 150 ms after Back on the code page, 3 of 13 runs got no Custom Tab, and in 2 runs a `browserFinished` came after the open, so the plugin sent no close after Allow. The journey waits until `BrowserControllerActivity` leaves the task before the second "Open sign-in page".
- **WebView stall.** When the Custom Tab is on top, Obsidian's WebView answers for about 60 s, and then Android stops it. Each step reads the WebView early, every adb and CDP call has a time limit, and the return to Obsidian restores the WebView.
- **Plugin file.** Install `apps/obsidian/dist-dev`. The page fetches it with `fetch`, because `requestUrl` crashes Obsidian with a file of about 20 MB.
- **CI.** Only an x64 Linux runner with KVM gives acceleration: give the runner user access to `/dev/kvm`, and install the emulator and the `x86_64` image with `sdkmanager`. This is read from the GitHub documents and not measured.

## Stays manual

The iPhone, the real GitHub and Google consent, and a passkey in the Custom Tab stay hand tests. A kill, Cancel, a cold start and a second vault are later steps of this journey.
