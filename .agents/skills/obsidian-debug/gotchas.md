# Probe gotchas

Read the section for the probe you run.

## Input and focus

### Trusted input

`el.click()` and `dispatchEvent(new KeyboardEvent(…))` send untrusted events. The browser
skips its own handling for them: Escape and a click outside never close a `popover="auto"`,
and close watchers group stacked popovers as one, so one Escape closes both. When the
browser's handling is the thing under test — popover light-dismiss, close watchers, user
activation — send trusted input through the window's `webContents`, no CDP needed:

```js
const wc = require("@electron/remote").getCurrentWebContents();
wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
```

Use `mouseDown`/`mouseUp` with `x`, `y`, `button: "left"`, `clickCount: 1` for a click at a
point. The window must hold focus, `document.hasFocus()` true, or the input and every focus
event go nowhere while `activeElement` still moves; pass `--no-throttle`, which warns when
the window lacks focus. Call `getCurrentWindow().focus()` first; when the user is working in
another app, the window may not keep it, and the check waits for them.

A pop-out is a window of its own: send its input through its own `webContents`, from
`require("@electron/remote").BrowserWindow.getAllWindows()`, and focus that window first.

Edit-menu shortcuts — Cmd+Z, Cmd+Shift+Z, Cmd+C, Cmd+V — reach the page as a trusted
`keydown` but never run the menu's own action, even in a plain `<input>`. Check that the
`keydown` arrives unprevented and goes where it should, then run the action as the menu
does: `webContents.undo()`, `.redo()`, `.copy()`, `.paste()`.

### Focus without the OS

A window the user has not focused reports `document.hasFocus()` false, and so does a CodeMirror
`view.hasFocus`: Live Preview reveal and other focus-dependent editor behaviour stay off.
Emulate focus through the window's debugger. The window keeps its place and the user's app keeps focus:

```js
(async()=>{const wc=require("@electron/remote").getCurrentWebContents();
if(!wc.debugger.isAttached())wc.debugger.attach("1.3");
await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled",{enabled:true});
return document.hasFocus();})()
```

Send `{enabled:false}` when the check is done.

### Menus bind their keys late

A `Menu` binds its keys a timer after it shows
([keyboard-scope.md](../../../apps/obsidian/policies/keyboard-scope.md) has why that orders
its Scope). A menu closed before that timer fires leaves its keys bound, and they swallow
the next Enter. Between seeing a menu and pressing one of its items, wait one
timer; [the e2e guide](../../../packages/e2e/AGENTS.md) → Page callbacks gives the helper that E2E cases await.

### CodeMirror editors

Reach an editor's `EditorView` from its content element: `el.querySelector('.cm-content').cmTile.root.view`.
Drive it with `view.dispatch({changes, userEvent: 'input.type'})` and read `view.state.doc.toString()`.
A pane mounts its editor after the click that opens it, and a row that holds fixed text has no editor —
poll until the editor exists before you drive it.

### Hidden window

A hidden, minimized, or covered window is throttled (`obsidian-cli.ts --help` lists the effects):
a probe that awaits `requestAnimationFrame` never answers. Pass `--no-throttle` to every call that
probes, scrolls, or captures. `document.visibilityState` can still read `hidden` — judge by frames
and events.

A timed run that lasts longer than one call needs the throttling lifted for its whole length: a throttled window ran a 2.6 s job in 345 s. Call `require("@electron/remote").getCurrentWebContents().setBackgroundThrottling(false)` before the run and `(true)` after it.

## Driving state

Values change through code, and DOM ops check how the UI looks and behaves.

| Target | Expression |
|---|---|
| Obsidian app config | `app.vault.setConfig(key, value)` |
| Fixture database write | Fork the built data, save `dataDirOverride` from [the active Zotero paths](#read-the-active-zotero-paths), point the plugin at the fork with `setDataDir`, write to the fork, restore the saved override, then remove the fork. Follow [Write to a data fork](../../../docs/fixture.md#write-to-a-data-fork). |
| ZotLit setting | `app.plugins.plugins.zotlit.settingTab.setControlValue("<key>", <value>)` |

`setControlValue` runs the same `SettingsService` path the rendered control does and persists to
the plugin's `data.json`; `getControlValue` reads the effective value back. Read the value first
and put it back when you are done.

## Zotero data

### Read the active Zotero paths

`zoteroPref` is an Effect service: read it through the plugin's bridge. The supported check is
`obsidian-vault.ts check`: it reports whether ZotLit in the open
Development Vault reads the Fixture's profile and database. For the values themselves:

```bash
obsidian-cli.ts \
  --code '{const s=app.plugins.plugins.zotlit.services;const p=s.bridge.runSync(s.zoteroPref.current);JSON.stringify({profileDir:p.resolvedProfileDir,databasePath:p.databasePath,dataDirOverride:p.dataDirOverride})}' vault=<id>
```

Change the data directory with `s.bridge.runSync(s.zoteroPref.setDataDir("<absolute path>"))`, and
call it again with the saved `dataDirOverride`, or `null` when it was empty, to restore it.

### Full-scale Fixture data

Build a Stress Build with `pnpm fixture stress`. Read the current Device Override with the
snippet in [Read the active Zotero paths](#read-the-active-zotero-paths), then point the live
plugin at the absolute path of the Zotero data directory that [the Fixture guide](../../../docs/fixture.md) lists:

```bash
obsidian-cli.ts \
  --code '{const s=app.plugins.plugins.zotlit.services;s.bridge.runSync(s.zoteroPref.setDataDir("<absolute path>"));"set"}' vault=<id>
```

Afterwards, restore the saved override as that section describes. This restores the vault-scoped
Device Override and reconnects the database service.
