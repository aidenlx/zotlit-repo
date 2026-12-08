# The Fixture

This guide describes the generated test environment for ZotLit and the commands that maintain it.

The [Fixture context glossary](../packages/scripts/GLOSSARY.md) defines the required terms for code and documentation.

## Mobile Fixture

### Start and connect

| Target                                         | Command and connection                                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real iPhone or Android phone on the same Wi-Fi | `pnpm fixture mobile`                                                                                                                              |
| Specific Wi-Fi address                         | `pnpm fixture mobile --host 0.0.0.0 --port 8765 --advertise 192.168.1.20` (use the computer's Wi-Fi address)                                       |
| Desktop Obsidian with the Mobile engine        | `pnpm fixture mobile --host 127.0.0.1`                                                                                                             |
| Android emulator                               | `pnpm fixture mobile` for the LAN address, or `pnpm fixture mobile --advertise 10.0.2.2` for the host's loopback address                           |
| External HTTPS tunnel                          | `pnpm fixture mobile --port 8765 --tunnel https://fixture.example.org` (use the HTTPS origin of a tunnel that forwards to `http://127.0.0.1:8765`) |

With `--advertise 10.0.2.2`, the printed device address works only inside the Android emulator. On the desktop, use `http://127.0.0.1:<port>` for the control page and the `pnpm fixture change` and `pnpm fixture api` commands.

The tunnel is a separate service that you start. The command accepts an HTTPS origin and prints the local forwarding target. Use either `--advertise` or `--tunnel`. On a phone, open `/itemTypes` at the printed device address to check the connection: expect `[]`.

Copy the complete phone vault, including `.obsidian`, to a fresh destination and open it in Obsidian. Use a separate copy on desktop, a shared folder or device storage on iPhone, or `adb push` into an Obsidian vault on Android. Follow the printed transfer steps. Enable community plugins. Each start of `pnpm fixture mobile` replaces the generated phone vault, so keep a separate copy for changes that must persist.

### Change the library and sync state

The [online-library Fixture Vault page](../packages/scripts/lib/fixture/vault-pages/online-library.md) has the exact change commands, fields, pause and key cases, and expected sync results. Use the page for a manual check or a recording with the Fixture's generated library.

### Reset and stop

From a second terminal in the same worktree, run:

```sh
pnpm fixture mobile reset
```

Reset reloads both accounts' original libraries and keys, restores the library versions, clears pauses and releases held answers. It keeps the server address and writes a new `.obsidian/plugins/zotlit/mobile-fixture-setup.json` with the reset flag in the generated phone vault. Close Obsidian in the target vault, copy that file to the same path in the target vault, and open the vault again. The development build removes this vault's online library data and account consent, selects the Fixture settings, and starts a first build. Other vaults keep their data.

To end the running server and free its port, run:

```sh
pnpm fixture mobile stop
```

Select **Sync now** on the phone to check the connection failure notice. The last good library remains readable. To start a new session, run `pnpm fixture mobile` again.

## Use the Fixture Vault

For plugin development, use the per-worktree Development Vault:

```sh
pnpm --filter @zotlit/obsidian dev:vault
```

This command builds the development plugin, creates or synchronizes the vault, and starts the watch build. An ordinary worktree uses `tests/fixture-vault-<worktree-folder-name>`. A Codex worktree under `.codex/worktrees/<id>/<repo>` uses `tests/fixture-vault-<repo>-<id>`. These names keep Development Vaults distinct across worktrees.

Name that vault in each Obsidian CLI command, as the first argument. A command without a leading `vault=` option reaches the window that answers first, so a machine with more than one open vault can answer from another worktree's Development Vault or from the repository's own. A probe that reports code you already replaced is the usual symptom, and `restart` or `plugin:reload` then acts on that other vault:

```sh
packages/scripts/scripts/obsidian-cli.ts --code 'app.vault.adapter.basePath' vault=fixture-vault-<worktree-folder-name>
```

Vault creation needs Obsidian 1.13.4 or later. Enable **Settings → General → Advanced → Command line interface**, and keep one Obsidian vault window open to host the registration calls.

ZotLit Reader alone runs the PDF reader pages in a vault of its own, with no ZotLit and no Zotero. Open it on a Fixture root of its own with `node packages/scripts/scripts/obsidian-vault.ts --fixture-root <root> open <vault> --plugins zotlit-reader`, after `pnpm --filter @zotlit/reader build:dev`. **Open all PDFs** (Settings → ZotLit Reader → **Reader**) is on after install, so `pdf-reader-embeds.md`, `pdf-reader-theme.md` and `pdf-reader-selection-links.md` need no setup there: PDFs, embeds, hover previews and canvas cards open in ZotLit Reader. Turn the row off, and a PDF from the file explorer opens in Obsidian's own PDF view; turn it on, and it opens in ZotLit Reader again. Turn ZotLit Reader off in Settings → Community plugins with the row on, and PDFs, embeds and hover previews go back to Obsidian; turn it on again, and ZotLit Reader takes them again.

### Excerpt-rendering acceptance inputs

Use a disposable Fixture for manual host checks. Keep every PDF reader closed,
run `pnpm e2e`, then repeat with a PDF reader open. On each supported host,
record the Obsidian version, Zotero version, PDF.js version, foreground or
minimized state, cold and warm times, and the final test result. A completed
check has explicit test output. A missing host or application version is an
unrun baseline, not a pass.

## Run a Paired Run

A Paired Run opens Paired Zotero and a Development Vault on the same Fixture. Use it to prepare both applications for a manual smoke test on macOS or Windows.

Before you start, install Obsidian 1.13.4 or later. Start Obsidian, enable **Settings → General → Advanced → Command line interface**, and run `packages/scripts/scripts/obsidian-vault.ts check`.

### Trial the Citation Index scan cases

Use the `all` Scope Case. Enable Pandoc Citations, Wikilink Citations, Annotation
Citations, and Show Formatted Citations, with the Pandoc Engine installed. Each
page gives inputs, expected outcomes, and CLI commands. Inspect the named page's
group in vault-wide answers because other Fixture pages cite the same Items.

### Trial the Pandoc export cases

Use these cases to compare the built-in and native export workflows in one Paired Run:

1. Start a clean Paired Run with `pnpm fixture open --purge`.
2. In Obsidian, open **Settings → ZotLit → Citations → Formatting**. Under **Native Pandoc workflow**, select **Save integration files**. Save `zotlit-cite.lua` and `zotlit.yaml` in one workflow folder.
3. In Paired Zotero, export the Items cited by `pandoc-export-success.md` as Better CSL JSON. Save the bibliography as `references.json`. Leave the Item cited by `pandoc-export-missing-bibliography.md` out of this file.
4. Open each note in Obsidian and run **ZotLit: Export note with citations**. Record the output file or the complete failure message.
5. Run native Pandoc for the same note. Use absolute paths and a separate output path for each case:

   ```sh
   pandoc "/absolute/path/to/input.md" --defaults "/absolute/path/to/workflow/zotlit.yaml" --bibliography "/absolute/path/to/references.json" --fail-if-warnings --output "/absolute/path/to/output.docx"
   ```

6. Compare the results with this checklist:

   | Fixture Vault note                      | Built-in result                                                                                                                                    | Native result                                                                                                                                                    |
   | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `pandoc-export-success.md`              | The export succeeds. Check the repeated source, Citation Fragments, Citation Run, literal citation, bibliography entries, and ordinary vault link. | The export succeeds. Check the same content against the built-in output.                                                                                         |
   | `pandoc-export-error-intent.md`         | The export stops because the `#cite:` target is not a Literature Note.                                                                             | The export stops with `unresolved-citation-intent`.                                                                                                              |
   | `pandoc-export-missing-bibliography.md` | The export succeeds because ZotLit fetches the bibliography item. Check for the Xu citation and bibliography entry.                                | The export stops on the citeproc warning that `xuLiteratureNoteWhose2019` is missing. Add that Item to `references.json`, then check that the next run succeeds. |

Keep Obsidian and Paired Zotero open during this trial. Save the outputs and failure text with the trial result.

### Trial the Zotero Local API

Run this trial on one Fixture:

1. Start a Paired Run with the API open, and record the Zotero HTTP port from the ready report:

   ```sh
   pnpm fixture open --local-api --no-grant-local-api-writes
   ```

2. Read from a terminal. Replace `<port>` with the reported port:

   ```sh
   curl -i -H "Zotero-Allowed-Request: 1" "http://127.0.0.1:<port>/api/users/0/items?limit=1"
   ```

   Record the `Zotero-Server-ID` response header, and the `key` and `version` of the returned Item.

3. In the Development Vault, open the Obsidian developer console and send the same request from the renderer:

   ```js
   await fetch("http://127.0.0.1:<port>/api/users/0/items?limit=1");
   ```

   The renderer sends `Origin: app://obsidian.md`, so Zotero closes the connection and the call fails. Add the `Zotero-Allowed-Request` header and send it again: the request now reaches the endpoint, and the response carries no `Access-Control-Allow-Origin`, so the CORS check fails it.

4. Send the same request through Obsidian's own request path in that console:

   ```js
   await require("obsidian").requestUrl({
     url: "http://127.0.0.1:<port>/api/users/0/items?limit=1",
     headers: { "Zotero-Allowed-Request": "1" },
   });
   ```

   This call succeeds and returns the Items.

5. Request a Write Authorization. Zotero opens its dialog; select **Allow** or **Always Allow**:

   ```sh
   curl -i -X POST \
     -H "Zotero-Allowed-Request: 1" \
     -H "Zotero-Server-ID: <server-id>" \
     -H "Content-Type: application/json" \
     -d '{"appName":"ZotLit Fixture"}' \
     "http://127.0.0.1:<port>/api/local/authorize"
   ```

   The response holds a 32-character `key`.

6. Write with that key. Replace `<item-key>` and `<version>` with the values from step 2:

   ```sh
   curl -i -X PATCH \
     -H "Zotero-Allowed-Request: 1" \
     -H "Zotero-Server-ID: <server-id>" \
     -H "Zotero-API-Key: <key>" \
     -H "Content-Type: application/json" \
     -H "If-Unmodified-Since-Version: <version>" \
     -d '{"title":"Local API write trial"}' \
     "http://127.0.0.1:<port>/api/users/0/items/<item-key>"
   ```

   A successful write answers `204 No Content` with `Last-Modified-Version`, and Zotero shows the new title immediately. A write without a key answers `401`, and a write without `Zotero-Server-ID` answers `428`.

Zotero keeps remembered keys in `zotero-profile/localAPIKeys.json`. Clear them from **Settings → Advanced → Clear Write Authorizations**, or restart the Paired Run with `--no-grant-local-api-writes` to prepare the authorization test state again.

## Regenerate the pristine Zotero template

Before regeneration, align these version declarations with the target Zotero release:

| Declaration                 | File                                            |
| --------------------------- | ----------------------------------------------- |
| `PINNED_ZOTERO_VERSION`     | `packages/scripts/lib/fixture/paired-zotero.ts` |
| `PRISTINE_SCHEMA_VERSIONS`  | `packages/scripts/lib/fixture/pristine.ts`      |
| `SUPPORTED_SCHEMA_VERSIONS` | `packages/db/src/queries/schema-version.ts`     |

Raise the pinned application version and the pristine schema values together. Widen the supported schema ranges when the target release writes versions outside the current ranges.

## Inspect, discard, or change the Fixture

Use the CLI help as the current reference for data-derived Library, Collection, Item, Note, and collision details. Run the script directly to print help without starting Turbo or rebuilding workspace packages:

```sh
node packages/scripts/scripts/fixture.ts --help
```

## Write to a data fork

For a check that needs database writes, use a named copy of the built Zotero data. The fork contains the data directory's assets and a consistent SQLite snapshot, including committed WAL data. Linked files outside the data directory keep their original paths; use the fork for database and copied-asset writes.

1. Build the Fixture if needed with `pnpm fixture`, then create the fork:

   ```sh
   node packages/scripts/scripts/fixture.ts fork scan-check
   ```

   The command prints the absolute `.scratch/acceptance-fixture/forks/scan-check` path.

2. Hold a Desktop Slot for the app check (`packages/scripts/scripts/desktop-slot.ts --help`). `zoteroPref` is an Effect service, so read it through the plugin's bridge. Read and save the current Device Override (`packages/scripts/scripts/obsidian-vault.ts check` reports whether ZotLit reads the Fixture):

   ```sh
   packages/scripts/scripts/obsidian-cli.ts --code '{const s=app.plugins.plugins.zotlit.services;s.bridge.runSync(s.zoteroPref.current).dataDirOverride}' vault=<id>
   ```

3. Point the plugin at the printed fork path:

   ```sh
   packages/scripts/scripts/obsidian-cli.ts --code '{const s=app.plugins.plugins.zotlit.services;s.bridge.runSync(s.zoteroPref.setDataDir("<absolute fork path>"));"set"}' vault=<id>
   ```

4. Write to `<absolute fork path>/zotero.sqlite` and run the app check. Keep the database handle closed between writes and plugin reads.
5. Restore the saved override with `s.bridge.runSync(s.zoteroPref.setDataDir(<previous value>))`, using `null` if that was the saved value. Restore it in the cleanup path even when the check fails.
6. Close any database handle on the fork and remove it:

   ```sh
   node packages/scripts/scripts/fixture.ts fork --remove scan-check
   ```

Rebuilding or discarding the Fixture also removes its forks. Restore the previous override before either operation.
