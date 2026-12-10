# A text Annotation is composed locally and created once with its text

Zotero's reader creates an empty text Annotation at the click, saves each keystroke as an update, and deletes the Annotation if it is still empty at the next deselect. Over the Local API that is one create and a stream of patches for each text box, an empty Annotation that Zotero shows while the user types, and a cleanup delete that ZotLit must own through every failure, also when the view closes before the delete runs. So the text tool of ZotLit's PDF reader holds the typed text in a local Text Draft, and when the draft is finished it creates one text Annotation with that text through the Local API; a draft with no text creates nothing.

## Considered Options

- **Create empty at the press and patch each keystroke, as Zotero does** (rejected): many writes for each box, each through the capability gate and the version check, and an empty Annotation in Zotero until ZotLit deletes it.
- **Create empty at the press, patch once at the finish** (rejected): still two writes and a delete path for an empty box, and Zotero shows an empty Annotation while the user types.

## Consequences

- A text Annotation appears in Zotero only when the user finishes typing, not at the click.
- A create that fails, or an Editing Capability that lapsed before the finish, takes the draft off the page, and the typed text is lost.
