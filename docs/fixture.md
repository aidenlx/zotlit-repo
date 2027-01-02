# The Fixture

The Fixture is the one disposable test environment of ZotLit: a Zotero data directory, a Zotero profile and an Obsidian vault. The code and the command help are its reference:

- `node packages/scripts/scripts/fixture.ts --help` lists the commands, the Scope Cases, the Vault Cases, the Zotero releases of Paired Zotero and the data of the Fixture, with no build. Add `<command> --help` for the options of a command.
- `packages/scripts/lib/fixture/spec.ts` is the Fixture Spec, the source of each Item, Annotation and Vault Case. This repository is public: give the spec and each test fixture only data of a published work, placeholders or invented values.
- The [Fixture context glossary](../packages/scripts/GLOSSARY.md) defines the terms.

This guide holds the procedures and the traps that the code does not state. Build the Fixture with `pnpm fixture` from the workspace root; `pnpm fixture paths` prints where it is.

## Mobile Fixture

The Mobile Fixture serves the library of the Fixture in place of zotero.org, for a phone, an emulator or the Mobile engine on desktop. Attachment files in Zotero storage stay on desktop.

### Start and connect

1. Run `pnpm fixture` once, so the phone vault gets the current pages.
2. Run `pnpm fixture mobile` and keep it running. `pnpm fixture mobile --help` has the address options. It listens on the LAN by default, because a first build over plain HTTP on the LAN passed on real phones ([phone results](https://github.com/aidenlx/zotlit-repo/issues/532)).
3. On a phone, open `/itemTypes` at the printed device address to check the connection: expect `[]`.
4. Copy the complete phone vault, including `.obsidian`, to a fresh destination, open it in Obsidian and enable community plugins. Use a separate copy on desktop, a shared folder or device storage on iPhone, or `adb push` into an Obsidian vault on Android. Follow the printed transfer steps and the [Android](../.agents/skills/obsidian-debug-mobile/android.md) and [iOS](../.agents/skills/obsidian-debug-mobile/ios.md) device guides.

- Each start of `pnpm fixture mobile` replaces the generated phone vault, so keep a separate copy for changes that must persist.
- With `--advertise 10.0.2.2`, the printed device address works only inside the Android emulator. On the desktop, use `http://127.0.0.1:<port>` for the control page and for the `pnpm fixture change` and `pnpm fixture api` commands.
- The tunnel of `--tunnel` is a separate service that you start.

### Change the library and sync state

Open the printed control page in a desktop browser, or use `pnpm fixture change` and `pnpm fixture api` with its origin as the address. Then select **Sync now** on the phone. The [online-library Fixture Vault page](../packages/scripts/lib/fixture/vault-pages/online-library.md) has the exact commands, the cases and the expected sync results.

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

The pages are in `packages/scripts/lib/fixture/vault-pages/`, and each build copies them to the Fixture Vault. Each page with checks states its own setup, cases and expected outcomes: open the page of the surface that you check and follow it. Pages with no checks, such as the research notes of the graph showcase, are content for screenshots and demonstrations. The [Fixture pages policy](../policies/fixture-pages.md) tells how to add one. The journeys in `packages/e2e/src/` are the automated checks.

Before you create, open or synchronize a Development Vault on the host, run `packages/scripts/scripts/obsidian-vault.ts check`. When it fails, the error tells what to do.

- Obsidian writes its own layout to `workspace.json` while a session runs, so a rebuild is necessary to restore the saved layout.
- `profile-examples/` holds documents for **Choose file…**. It is outside the template folder, so they are not installed Profiles.
- To see a note create refuse a missing Shared Partial, delete `zotlit-partial.book-details.md` from the template folder and create a Literature Note for a book. The create names the partial and writes nothing.

**ZotLit Reader alone.** The PDF reader pages also run in a vault with no ZotLit and no Zotero. Build the reader with `pnpm exec turbo run build:dev --filter=@zotlit/reader`, then open the vault on a Fixture root of its own: `node packages/scripts/scripts/obsidian-vault.ts --fixture-root <root> open <vault> --plugins zotlit-reader`. **Open all PDFs** is on after install there, so skip the step of a page that turns it on.

### Query Files

A Query File has no text for its own checks, so they are here.

- `literatures/rougierTenSimpleRules2014.md` and `query-files/Lab overview.md` embed `query-files/Lab annotations.zotquery`. Open both side by side and make a change in one embed: the change saves to the Query File and shows in the other embed. **Update Note** leaves the embed in the Literature Note in place.
- `query-files/Reading list.zotquery`: expand an Item into its Attachments and Annotations, and create a Literature Note from the "Literature note" column.
- `query-files/Vault cells.base` and `query-files/Vault cells.zotquery` show the same values in a Base and in a Table. Compare their cells side by side.
- `Long lists/` has one Query File for each layout, and `Embeds.md` embeds all of them. Fill My Library with a Stress Build (`pnpm fixture stress --library-items <count>`), then check scrolling, a scroll bar drag and a long embed in a note.
- `query-files/Filter case.zotquery` states each case and its expected result in the view name. Open the Filter of each view: a text row reads "contains" for `icontains`, and "contains, match case" for a saved `contains`.
- `query-files/Formula lab.zotquery` and `query-files/Annotation formulas.zotquery` are for the Filter Expression editor. Every view returns rows, and no Formula has a Fault on the Fixture data. Open the filter or a Formula's property page, then try these checks:

  - Type `title.` in a condition to see the text methods, or `firstAuthor.` to see the record members.
  - Type `tags.filter(` or `tags.reduce(` to see the Signature Hint, then `value.` inside the call to see completion for the lambda parameter.
  - Type `formula.` or `vault.` in a condition, or `vault[` or `custom[` to see the quoted keys.
  - Change `formula.decade` to `(date.year / 10).floor(` to see the Syntax Fault underline. Change `formula.decadeLabel` to read `formula.nope` to see an unknown-name Fault in the Formula and in the column header.
  - Switch a typed row, such as "Year is on or after 1950", to an expression with its `<>` button to see its Expression Colors.

## Run a Paired Run

`pnpm fixture open` opens Paired Zotero and a Development Vault on the same Fixture and exits. `pnpm fixture dev` also watches both builds until `Ctrl-C`. The PAIRED RUN section of the help has the ports, the Local API and the host-vault check, which must pass first.

`pnpm fixture open` leaves Paired Zotero running. When the check is done, close it and remove the Development Vault:

```sh
pnpm fixture stop
packages/scripts/scripts/obsidian-vault.ts remove --purge
```

A Paired Zotero session can change the generated database. Run `pnpm fixture stop` and then `pnpm fixture` to reset it. For a Zotero with an empty library and no Fixture, use `pnpm zotero-profile --help`.

- **`demo` Vault Case:** the PDF of Ioannidis 2005 does not hold the External Annotation `XTPPV7Q3`. When a Paired Zotero opens that PDF in its reader, Zotero imports the file again and erases the row. The next build restores it.
- **`docs` Vault Case:** a Paired Run loads ZotLit once to point it at the Fixture, and that load saves a settings file. A walk that teaches the first launch disables ZotLit, deletes `.obsidian/plugins/zotlit/data.json`, and enables ZotLit again, as `connect-zotero-to-obsidian.walk.e2e.ts` does. The Device Overrides stay set.

### Trial the Citation Index scan cases

Start at `citation-scan-forms.md`: it gives the settings that the other `citation-scan-*` and `pandoc-export-*` scan pages use. In vault-wide answers, inspect the group of the page that you check, because other Fixture pages cite the same Items.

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

Zotero refuses each request that it reads as browser traffic. A request is browser traffic when its `User-Agent` starts with `Mozilla/`, or when it carries an `Origin` header. Zotero closes the connection, so the caller sees a network failure and no status code. The `Zotero-Allowed-Request` header lifts this refusal. Zotero sends `Access-Control-Allow-Origin` for the bookmarklet origin only, so a renderer `fetch()` from Obsidian's `app://obsidian.md` origin fails the browser's CORS check even when the request reaches the endpoint. Obsidian's `requestUrl()` runs out of the renderer, so the CORS check does not apply to it. ZotLit itself uses the Node transport in `packages/obsidian-desktop/src/http-client-node.ts`, so step 4 is a console-level trial only.

Use this trial to measure both effects on one Fixture:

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

   The response holds a 32-character `key`. With **Allow**, the response says `"remember": false`, and Zotero spends the key on the first authenticated request, whether that request succeeds or fails. With **Always Allow**, the response says `"remember": true`, and the key stays valid until you clear it. ZotLit keeps only a key from **Always Allow**. A denial answers `403` with `{"denied": true}`. Zotero accepts five dialog requests each minute and answers further requests with `429`.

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

## Raise the Zotero release of the Fixture

The Fixture starts from the package `@zotlit/pristine-zotero`: the database and the citation styles that the first run of one Zotero release makes.

To raise the release, make two pull requests, because a package is published only from `next`.

1. In the first pull request, set the release in `packages/scripts/upstream/pristine-zotero/zotero.json`, and add its two checksums to `packages/e2e/container/Dockerfile`. After the merge, the workflow **Publish the pristine Zotero data** starts that Zotero in the Run Container image and uploads the package to `https://packages.zotlit.com/pristine-zotero/<commit SHA>.tgz`.

   The image build also starts that Zotero with the pinned Better BibTeX. Before the merge, build the package on this computer as shown below. If the build stops with "Better BibTeX was not ready", set `PINNED_BETTER_BIBTEX_VERSION` and `BETTER_BIBTEX_SHA256` in `packages/scripts/lib/fixture/paired-zotero.ts` to a Better BibTeX release that supports that Zotero, in the same pull request. If there is no such release yet, stay on the current Zotero until there is one.

2. In the second pull request, set that address in the catalog of `pnpm-workspace.yaml`, run `pnpm install`, and change these declarations:

   | Declaration                 | File                                            |
   | --------------------------- | ----------------------------------------------- |
   | `DEFAULT_ZOTERO_VERSION`    | `packages/scripts/lib/fixture/paired-zotero.ts` |
   | `PRISTINE_SCHEMA_VERSIONS`  | `packages/scripts/lib/fixture/pristine.ts`      |
   | `SUPPORTED_SCHEMA_VERSIONS` | `packages/db/src/queries/schema-version.ts`     |

   `pristine.test.ts` fails when the package comes from another release than `DEFAULT_ZOTERO_VERSION`.

If the upload fails, or to harvest the same release again, start the workflow by hand: `gh workflow run publish-pristine-zotero.yml --ref next`. To build the package on this computer, with Docker, run `node packages/e2e/src/harvest-pristine-zotero.ts --output <folder>`.

Two harvests of one release differ in two random identifiers that Zotero makes and in the recorded time, so the lockfile holds the checksum of the one harvest that the tests use.

## Write to a data fork

A guest of `/obsidian-debug` builds its own Fixture at each start, and Docker removes it at the end: write to the guest's `databasePath` (from [Read the active Zotero paths](../.agents/skills/obsidian-debug/gotchas.md#read-the-active-zotero-paths)) and skip the fork.

For a check that needs database writes in a host check, use a named copy of the built Zotero data. Linked files outside the data directory keep their original paths; use the fork for database and copied-asset writes.

1. Build the Fixture if needed with `pnpm fixture`, then create the fork:

   ```sh
   node packages/scripts/scripts/fixture.ts fork scan-check
   ```

   The command prints the absolute `.scratch/acceptance-fixture/forks/scan-check` path.

2. Hold a Desktop Slot for the app check as the host check of `/obsidian-debug` describes. `zoteroPref` is an Effect service, so read it through the plugin's bridge. Read and save the current Device Override:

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
