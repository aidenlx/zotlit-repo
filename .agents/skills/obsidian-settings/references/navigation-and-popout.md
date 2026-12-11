# The settings window

## Verifying on screen

`app.setting.open()` shows the settings modal in a window of its own when the vault config
`settingsPopoutWindow` is on, which is the default. A harness that runs JS in the main window and
captures that window (`/obsidian-debug` drives one) then shows no settings. To keep the modal in
the main window, turn the config off before `open()`:

```ts
app.vault.setConfig("settingsPopoutWindow", false);
```

The value goes to the vault's `.obsidian/app.json`, so set the old value back when the check ends.
Each `open()` reads it, so no reload is necessary: `close()` and then `open()` moves a modal
that shows already.

To check the settings in their own window, keep the config on and reach that window from the main
renderer:

```ts
const win = app.setting.getPopoutWindow();
win?.document.querySelector(".vertical-tab-header");
win?.electronWindow.webContents
  .capturePage()
  .then((img) => require("fs").writeFileSync("<abs>.png", img.toPNG()));
```

That window is not a workspace window, so `app.setting` is the only handle on it. Its body has the
class `is-popout-modal`. `open()` points `activeWindow` and `activeDocument` at it, so reach the
main window as `window` and `document`.

`revealSetting` flashes the row with the class `is-flashing` for 750 ms, which ends before a
capture returns. Assert the class on the row in the DOM.
