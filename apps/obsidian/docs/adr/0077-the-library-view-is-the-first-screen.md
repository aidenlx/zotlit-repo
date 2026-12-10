# The Library View is the first screen

On a first install, ZotLit opens the Library View, not the Welcome View. It opens once, through the release flow that opened the Welcome View, and the researcher sees their papers before any setup. Browsing, search and opening a PDF need only the Zotero database, so the Library View asks for nothing more. The Welcome View keeps its logic but renders as a dismissable banner above the Library View while setup is incomplete. There is no "Create your first literature note" step, since the list under the banner is already the library. Better BibTeX and the local server are named only at the action that needs them ([#1554](https://github.com/aidenlx/zotlit/issues/1554)).

## Considered Options

- **Keep the Welcome View as the first screen** (rejected): it opens on setup steps, and the researcher sees requirements before they see their library.
- **Remove the Welcome View** (rejected): the upgraded state's Migration Prompt and the connection readout still have to reach v1 upgraders.
- **The Library View first, with the Welcome View as a banner** (chosen): the first thing on screen is the library, and setup appears beside it, not in front of it.

## Consequences

- The Welcome View has no tab, and the `zotlit-welcome` view type is not registered (no stub view type is kept just to redirect a tab restored from an old workspace): such a tab shows as Obsidian's view of an unloaded plugin, and the researcher closes it.
- The banner keeps the documentation and community links in view, as the Welcome View tab did: they are how a new researcher finds the docs, the discussions and the changelog, so they stay visible rather than folded into a menu. They show whenever the banner shows, in every mode and section: the setup checklist, the Migration Prompt, the template conversion, or a banner the "Open welcome view" command asked for; the vertical timeline of the old Welcome View tab does not fit a banner.
- An update of ZotLit shows in the banner, in place of a separate update notice. When the recorded version is older than the running one, and release notices are on, the launch check reuses an open Library View or opens one as the first screen does, in the active leaf only while it is empty and otherwise in a new tab, so neither a first install nor an update replaces the note the researcher has open, and the banner shows an update section: "ZotLit updated to <version>" with a "What's new" button that opens the Release Note, beside the Help Links.
- Whether the banner shows is saved state in plugin data (`welcome.dismissed`, `welcome.requested`, `welcome.steps-shown`), not ephemeral session state. The dismiss button, "Welcome & help", the "Open welcome view" command, the settings button "Review conversion", setup completing and an update all write it in plugin data, so the banner a researcher sees before a reload is the one they see after it, and the pressed state of "Welcome & help" follows it.
