# The settings hub is the Literature Note

After ADR 0031 the settings tab had eight page rows and no inline setting: the Profile bindings sat on a page named "Literature note profiles", the default Profile's Managed Frontmatter sat two pages deep under "Templates", and a "Templates" page survived beside a Profile whose document _is_ the template ([#878](https://github.com/aidenlx/zotlit/issues/878)). A new user met the word Profile before their first note, and an upgrader who knew the "Note import" page had no page to find ([#902](https://github.com/aidenlx/zotlit/issues/902), [#905](https://github.com/aidenlx/zotlit/issues/905)). Decided in the [#835](https://github.com/aidenlx/zotlit/issues/835) settings grill, with the shared mental model of ADR 0025: the Literature Note is the primary authoring object, so its settings are the tab.

**The main page is the default Profile.** The default Profile's Literature Note bindings render inline on the ZotLit settings page as ordinary settings — Literature note folder, Imported note folder, Citation and references style, and Templates and properties — while the remaining Imported notes bindings (Use colored highlight syntax, Render annotations from template), with the shared Highlight mappings, live on the "Imported notes" page. No heading names the default Profile on the main page, and its shape never changes with the Profile count; "Default" is named only on the Literature note profiles page, as the first row of the list, where the comparison with other Profiles happens. The word Profile reaches a beginner as the name of that page row and in the description of the Templates and properties row.

**The Templates page dissolves.** Citation text (replacing `cite`/`cite2`) moves to the Citations page; the template folder, the JavaScript Templates gate, and trim form a "Template engine" group on an "Advanced" page that replaces Maintenance. Zotero database, Library, and Live updates merge into one "Zotero" page. Shared Partials sit on the Literature note profiles page, because all Profiles share them.

**The settings tab edits no legacy setting.** Managed Frontmatter has one editor, the template document: the settings tab shows one "Templates and properties" row that points at Customize, never a field list, and the eject carries the current `note.frontmatter-fields` into the ejected document so no field is lost. While the legacy template conversion is pending, every legacy surface — the field list, the `note`/`content`/`annotation`/`filename` slot rows — is hidden rather than shown read-only; the conversion reminder is the only trace. Settings row names stay stable across the move so Obsidian's own settings search still lands old names, and the docs settings reference carries a "Where settings moved" table; no in-app notice announces the move.

## Considered options

- **Keep subsystem pages and tidy them**: leaves "Templates" beside "Profiles", the exact ambiguity [#878](https://github.com/aidenlx/zotlit/issues/878) names, and keeps every setting one click deep.
- **Profile list with Default as first row, edit each on a drill-down page**: shows the concept to everyone and contradicts ADR 0031's "the file is the editor".
- **Name the default Profile on the main page once a second Profile exists**: makes the page change shape under the user; the Profiles page already has the row format to explain inheritance.
- **A one-time "settings moved" reminder for upgraders**: dropped for simplicity; stable names plus search plus the docs table cover the same need.
- **A Properties list editor in settings while the default Profile is built-in**: two editors for one thing, a dual-mode row, and [#903](https://github.com/aidenlx/zotlit/issues/903)'s read-only window; dropped for one extra Customize step.

## Consequences

- `apps/obsidian/src/setting-tab/` loses `templates.ts` as a page and `frontmatter.ts` with its field modal, and the merged Zotero and Advanced pages live in `packages/plugin-shell/src/obsidian/setting-pages/`; deep links resolve by row ID and keep working, the Welcome quick-start link retargets to the Zotero page.
- `Profile.ejectDefault` builds the document from the current `note.frontmatter-fields`, not the built-in defaults; `note.frontmatter-fields` survives in the schema as conversion and eject input and as the Managed Frontmatter of a note rendered without a Profile document.
- Message keys for moved rows keep their English text.
