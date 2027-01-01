# Obsidian on a phone: reference

[SKILL.md](SKILL.md) holds the steps and the rules that each job needs. This file holds the platform facts that no script holds, and the rules of the device tools themselves.

## Facts that no script holds

Seen on the Pixel 7a (Android 17, WebView 158) and the iPhone (iOS 18.6) with Obsidian 1.15.1 on 2026-12-11.

- In the background, the timers of the page stop. A 1 s interval had a gap of 120 s on the Pixel and 228 s on the iPhone. A WebSocket that died in the background reports `close 1006` only at the return. On the iPhone, a socket gave no close event for 3 min 49 s in the background; then the `error`, the `close 1006` and the change to `visible` came in the same millisecond.
- The first WebSocket open on the Pixel took 7 to 10 s in 3 of 4 samples. The iPhone opened in 1 s.
- This pnpm refuses `pnpm -s device-slot …` with exit 2. Write `pnpm device-slot …`.

## One keychain for all vaults

Read in the code of Obsidian 1.15.1, and seen on the emulator on 2026-12-23.

- **From 1.16 on**, each vault has its own secrets (read in the code of 1.16.2). Obsidian copies the shared ones into each vault that it finds at the first start.
- Before 1.16, on Android and iOS, all vaults of the device use one keychain. `app.secretStorage.listSecrets()` gives the secrets of every vault, and `deleteSecret(id)` deletes a secret for every vault: a disposable vault has no secrets of its own. There is no `removeSecret`.
- Obsidian keeps the secrets in one record, `secrets-encrypted`, of the secure storage of the app. On the desktop, each vault has its own record, in the `localStorage` key `<app.appId>-secrets-encrypted`.
- `phone.mjs` puts the refusal of `deleteSecret` in the page before each expression. It stays until a page reload or the end of the hold.
- These ways go round the refusal: a new or empty value over a secret with `setSecret`, which the plugin also uses; a write to the internals of `app.secretStorage`; and a raw `adb`, CDP or `pymobiledevice3` call after a page reload, before the next script call.
- `handover.mjs` compares only the names, so it does not find a secret with a new or empty value. A hold of the emulator has no handover.

## The native interface

Read in the code of Obsidian 1.16.2 and seen on an iPhone 16 (iOS 27.3), a Pixel 7a and the emulator on 2026-12-24. The setting is "Native interface", on by default (`mobileNativeInterface`), and `app.nativeChrome.isShown()` tells if it is in use.

- **Which device has it:** an Android phone, and an iPhone whose Obsidian registers the handler `nativeChrome`. The iPhone SE does (iOS 27.3.1 and Obsidian 1.16.2, read on 2027-01-01). Obsidian does not offer it on an iPad: there `app.nativeChrome` shows nothing native and all is in the one page.
- **On and off:** the setting belongs to the vault and applies at once. To try both, use `app.vault.setConfig("mobileNativeInterface", false)` in a disposable vault. On an iPhone, `screen.mjs` reads the page only after a `relaunch.mjs`.
- **Windows:** each sidebar is a page of its own, `about:blank#sidebar-left` or `-right`, and so are the settings. The main page opened them, so it reaches their DOM. The main page is the one with `window.opener === null`: on the iPhone, the settings have the address of the app page. A sidebar fills the screen from its top left corner. The settings of the iPhone are a sheet at the bottom of the screen, less high than the main page, with a `screenY` of 0.
- **Settings:** the content is in `app.setting.modalEl`. `app.setting.containerEl` can be detached and empty.
- **Dialogs and notices** open in `activeDocument`: a dialog that a setting opens is in the window of the settings. A native notice keeps its `.notice` element, with the class `mod-native`.
- **Menus** are not in the DOM. `app.nativeChrome.menus.menus` holds the open ones that the page made, each with `menu.items`, but not the menu of the New button of an iPhone. Touch an entry with `screen.mjs tap <name>`. On iOS, the search for a name goes through all elements and can scroll a long page, which closes the menu for selected text (Copy, Look Up). Touch its entry by a point of a screenshot there. On Android, a menu is a window of its own: `uiautomator dump` shows it only with `--windows`, and Back closes it (Escape does not).
- **Motion:** a sheet such as the quick switcher slides in for about half a second, and so does a sidebar, as a native view: its page already reports the final place. Touch an element after the slide, or the touch lands beside it. The animation settings of Android do not stop the slide of a sidebar.
- **Bottom bar of the iPhone:** its buttons take the touches from 49 px above the bar that they draw (iPhone 16). A sidebar has no such zone.
- **Long press on the iPhone:** Obsidian opens the menu itself, 800 ms after `touchstart` and 1200 ms on a draggable element. iOS starts to drag a draggable element or a link after 650 ms, and that stops the menu, unless the element uses the drag manager of Obsidian.

`all(<selector>)` of `eval.mjs` searches each of these windows. `screen.mjs` sees all of it, as the user does.

## One script for many steps

The comment above `connect()` in `scripts/live.mjs` lists each call. This is a whole check of a build, from a phone with another vault open; it took 17 s on a Pixel 7a (2026-12-24):

```js
import { connect } from "<path to this skill>/scripts/live.mjs";

const phone = await connect();
await phone.vault();
await phone.zotero();
await phone.install("apps/resources/dist-dev", "apps/obsidian/dist-dev");
await phone.eval('app.commands.executeCommandById("zotlit:open-library-view")');
await phone.until("all('[data-query-papers-row]').some((row) => row.checkVisibility())");
await phone.tap({ css: '[data-query-papers-row="R4FRST22"]' });
await phone.shot(".scratch/card.png");
```

- Build the plugins before the hold: `pnpm exec turbo run build:dev --filter=@zotlit/obsidian --filter=@zotlit/resources`.
- For a library of your own, fill a `FakeZoteroApi` of `@zotlit/web-library/fake-zotero-api` and give it to `zotero()`. Change it during the check to test a sync.
- Points are in the pixels of the page. A real touch reaches the native parts too, so use a point of a screenshot for a part with no name, divided by `devicePixelRatio`.
- **Soft keyboard (Android):** `type()` taps the keys of the open keyboard, so the text goes through the input method, as for a person. It reads the keys by their names with `uiautomator`, about 3 s for the letters and 3 s more for the signs, one time for each size of the screen. Give `gap` to type slowly. The first Back closes the keyboard, the next one goes to Obsidian.
- **Above the keyboard:** the window keeps its height under the keyboard, so `elementFromPoint()` and `checkVisibility()` find elements that nobody sees. `boxes()` gives the part above the keyboard in `seen`. It does not know a cover, such as the floating header of a view or a native notice: look at a screenshot too.
- `touch()` is the base of `tap` and `drag`: each finger is a list of `[ms, x, y]`. On Android, more than one finger needs the full screen, not a smaller `size()`.
- An iPad window reaches the asked width within some 12 pixels. A height well under the full one comes out shorter, and never under 486 ([Windows of iPadOS](#windows-of-ipados)): read `phone.screen()`. Below 600 pixels, Obsidian treats it as a phone.
- `phone.device` goes to `adb()` or `pymobiledevice3()` of `phone.mjs` for all that has no call here.

Seen on an iPad 10 (iPadOS 27.3) on 2026-12-24: the touchscreen of iOS counts from the corner of the upright device, a screenshot follows the direction of the screen, and `window.orientation` tells the direction. `live.mjs` converts the points.

### Windows of iPadOS

Measured on an iPad 10 (iPadOS 27.3) on 2026-12-31, with drags of the lower right corner from the full screen.

- **Place:** the window stays in the middle. A height well under the full one lifts it off the top: in landscape, `size(700, 440)` gave 701 by 486 at 110 points from the top, and in portrait, `size(820, 600)` gave 820 by 486 at 300 points. `size(700, 700)` stayed at the top.
- **No page knows its place:** `screenX`, `screenY` and `outerWidth` say the same in each place. While the window is smaller than the screen, `live.mjs` paints a mark in the page for each touch and finds it in a screenshot, which it writes to no file. This takes less than a second. With no mark on the screen, it touches nothing.
- **Each direction keeps its own size, and a read can hide it.** Only a drag in a direction changes the size that iPadOS keeps for it. When `size()` fills one direction, the other one reports the full screen too, but its smaller window comes back as soon as one direction gets smaller again. So call `size()` in a direction before you turn away from it. The first `size()` of a hold turns the iPad once to read both directions. The end of a hold puts back both as they read, with drags in each: it clears a smaller window that was hidden at the start, because a read cannot tell it from the full screen.
- **Soft keyboard:** it can cover the corner, and a drag there types. `size()` closes it first.
- **The three buttons of the window are out of bounds.** Their first tap makes them large for some seconds, and no script can tell if they still are. A second tap there closed or minimized Obsidian and left the Home Screen. Use `phone.size()`, and touch nothing outside the page of Obsidian.

## Touches and the system

A page knows neither what is on the screen nor where the system takes a touch first. On 2027-01-01 a script dragged on the Pixel 7a from 14 px above the lower edge. Android went to the Home Screen. The page in the background still gave the box of each button, so the next 3 drags and 3 taps went to the Home Screen of the owner. The end of that hold got no answer from the page, and the test vault stayed on the phone.

So `live.mjs` reads the system before each input. When it refuses, it throws, and the message names what is in front, or the zone and its source. After a touch at a point or at `{ css }`, it reads that the page saw each finger go down within 8 px of its point, and throws `STOP` when not. One exception: iOS gives the page no event of a stroke on content that still scrolls after an earlier one, so there an unseen finger that moves passes. An unseen tap or long press always throws: wait until the content rests before a tap. Let each of these errors end the script: a caught one leaves the script in front of an unknown screen. After a refusal, choose another point, further inside the page. `live.mjs` does not move the point, because the touch would hit another target.

| | Obsidian is in front when | A tap or a long press keeps out of | A drag begins and ends outside |
| --- | --- | --- | --- |
| Android | the window with the focus belongs to it (`dumpsys window`) | the status bar and the navigation bar | these, and the gesture zones that Android names: on the Pixel 7a 30 px at the left and right, 32 px at the lower edge |
| iOS, iPadOS | `document.visibilityState` is `visible` | the safe area of the page, and its upper 20 px: after a turn, an iPhone SE draws the status bar and its page reports no inset | 48 px from each edge, and 24 px above the home indicator. iOS names no zone |

- **A native part gives the page no touch:** a bar or a menu of the native interface, a key, a handle of a text selection. Tap it by its name, because a point there throws `STOP`.
- A drag to scroll starts in the middle of the content, not near its lower end.
- **Android:** the resumed activity still names Obsidian under the open notification shade. A dialog of the system or a file picker has the focus of another app, so a tap on it is refused: the owner answers it.
- **iPad:** the page is `hidden` with Settings in front. **iPhone SE:** a page in the background gives no answer until it is back, and `document.hasFocus()` is false with Obsidian in front.
- **Not measured:** what an iPad or iPhone page says under the Control Center, a dialog of the system or the app switcher, and beside a second window; and Android with three navigation buttons.
- The start and the end of a hold bring Obsidian to the front with an intent, and print `NOT IN FRONT` with the app that was there.

## Leaves and taps

Read in the code of Obsidian 1.15.1 (`refs/obsidian-app-1.15.1/app.js`, line numbers of that file) and seen on the emulator on 2026-12-12.

- A leaf becomes active on `pointerdown` (capture) and on `focusin` in its container (the constructor of the leaf, lines 68811 to 68820). `element.click()` sends only `click`, so it makes no leaf active.
- `getLeaf(false)` gives `getUnpinnedLeaf()` (line 123490): the active leaf when it can navigate. A link or a file that opens after `element.click()` opens in the leaf that was active before, also when that leaf is a hidden tab.
- `revealLeaf(leaf)` (line 123837) selects the tab of the leaf and focuses the container of the workspace, not the leaf. The active leaf does not change. A leaf is on the screen when it is the selected tab of its tab group: `leaf.parent.children[leaf.parent.currentTab] === leaf`.
- `tap(<element or CSS selector>)` in an `eval.mjs` expression sends `pointerdown`, `pointerup` and `click` at the centre of the element. On Android, `adb shell input tap <x> <y>` is the equal from the Mac: x and y are screen pixels, so multiply the centre in CSS pixels by `devicePixelRatio` and add the place of the WebView on the screen.
- `tap()` reaches only an element of a page, and its long press opens no menu. For a native button, a menu, a long press, or the Back and Forward buttons of the bottom bar, use `screen.mjs tap`, with `--hold 1300` for a long press. The commands `app:go-back` and `app:go-forward` move through the history of the leaf, but they do not test the buttons.
- On the emulator, tab A was active and `revealLeaf` selected tab B. Then `element.click()` on a link in B opened the link in A, a hidden tab, and B stayed on the screen. `tap()` on the same link opened it in B, the selected and active tab.

## Which device to hold

- **Each device of the platform can answer the question:** give `--device ios` or `--device android`. The run takes the first one that is free. `android` can give the emulator.
- **The question is about one device**, such as its screen size, its budget or a fault seen on it: name `iphone`, `ipad`, `pixel` or `emulator`.
- **You compare jobs with each other:** they stay on one device. Name the one that the first job got.

## Rules of the device tools

| Rule | Enforced by |
| --- | --- |
| Give the phone back when the job is done | `device-slot run`: a hold without `--measure` ends at its cap after its admission; `device-slot.test.ts` |
| Wait for the hold of another session, and leave its length alone | `device-slot run` gives no notice without `--give-notice`; `device-slot.test.ts`. A hold without `--measure` has a cap, so `--wait 35m` outlasts it, and a waiting run ends a hold 2 min past its end by itself. |
| Take the wait, the length and the end of a hold from `pnpm device-slot history`, not from the times of files | The slot writes one line for each hold, and for each run that left with no device; `device-history.test.ts`, `device-slot.test.ts` |
| Put a plugin build only with `install.mjs` | `vault.mjs push` refuses a path in the plugins folder |
| With a simulated Zotero, test a development build | `install.mjs put` refuses a release build; `device-slot.test.ts` |
| Put files in the folder of the open vault | `vault.mjs`: it reads the folder from the page, refuses another vault, and checks each size that the page reads |
| Keep the old build, its data and its log; install a pack, not enabled | `install.mjs`; its restore touches only the files of the put |
| Hold only a phone that its owner offers for tests | `device-slot` holds only a phone that the list of phones for tests names (`pnpm device-slot --help` gives its path), refuses each other phone, also by its serial, and `status` reads nothing from it; `device-slot.test.ts`. Prose only: only the owner of a phone adds it to the list |
| Tell what to do when the phone drops during the hold | Each script: one message that names `pnpm device-slot status` or `repair`, and exit 69 |
| An Android emulator of a ZotLit AVD runs only while a holder of the device slot has recorded it: `pnpm e2e:mobile`, or by hand `pnpm device-slot run --device emulator -- <command>` | The Memory Guard sends SIGTERM to each qemu-system process of a ZotLit AVD with no valid record, 60 s after its start (zotlit-repo#1178, key `endStrayEmulators`); mobile-setup and the device slot stop the emulator and remove the record at the end of the run and on SIGTERM, SIGINT and SIGHUP |
| Attach again an iPhone or iPad that usbmuxd dropped, with no cable | `device-slot run` after it gives the hold, and `repair` for a phone that no session holds: they re-enumerate its USB device with [`usb-reenumerate.c`](../../../packages/scripts/lib/usb-reenumerate.c), as a new plug does; `device-slot.test.ts` |
| Tell "not connected", "on the cable but dropped by usbmuxd" (with the time of the drop) and "reachable" apart | `linkProblem` and `readDropTimes` in `device-slot.ts`; `device-slot.test.ts` |
| Restart adb only when it lost an Android device | `repairAdb`: a restart re-enumerates each Android device, so it leaves adb running when adb lists them all |
| Bring Obsidian back with no restart | `background.mjs`: it launches with the job `launch` of `ios-phone.py`, which leaves a running app as it is, or the launcher intent, and exits 3 when the pid or the page's `timeOrigin` changed |
| Bring Obsidian to the front before the put-back of a hold | `handover.mjs` at the begin and the end of each hold, with an intent and no touch; `NOT REPAIRED` when it stays behind another app |
| Start Obsidian again only on purpose | `startObsidianAgain` in `phone.mjs`, the only code that sends `ios-phone.py` a `launch` with `kill`, or `force-stop`; `relaunch.mjs` calls it, and `handover.mjs` at the end of a hold whose page showed a vault at its start and shows none now |
| Serve files on a route that the phone reaches, and stop the server | `serve.mjs`: `adb reverse` to `127.0.0.1` on Android, the LAN address on the iPhone, both removed at the end |
| Reach the held iPhone, not the first one that usbmuxd lists | A hold of an iPhone sets `PYMOBILEDEVICE3_UDID`, so a `pymobiledevice3` call with no `--udid` in the command reaches it; the scripts also pass `--udid` |
| Run pymobiledevice3 through mise and uv | The scripts. Prose only for a manual `pmd` call in ios.md |
| Write `pnpm device-slot` | pnpm: exit 2 on `-s` |
| Make a leaf active as a finger does | `tap()` of `eval.mjs`, or `screen.mjs tap`. Prose only: page code that calls `element.click()` |
| Keep a secret out of `obsidian-cli.ts --code` on desktop | Prose only, in [obsidian-debug](../obsidian-debug/SKILL.md): the CLI cannot tell a secret from code |
