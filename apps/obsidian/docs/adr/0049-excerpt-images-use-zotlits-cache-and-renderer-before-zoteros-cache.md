# Excerpt Images use ZotLit's cache and renderer before Zotero's cache

Zotero can remove an Excerpt Image after a change of ink colour or position, and its PNG carries no stamp that tells which Annotation and PDF made it. ZotLit takes an Excerpt Image from its own valid cache first, then renders it without a PDF reader open, and uses Zotero's PNG only when neither step gives an image. Zotero stays the authority for the saved Annotation; ZotLit owns only the derived images.

## Consequences

- The freshness of a PDF is its file size and modification time, not a hash of the file: a replaced PDF with the same size and time can reuse an earlier image. This avoids reading the whole file at each check.
- A new image in the vault gets a new name, and a vault image never changes after it is written, so an update of one note leaves the images that other notes embed. Clearing or evicting the cache leaves the vault images.
- On a failed refresh, a note keeps an earlier image only when its real path, after symlinks, is inside the vault and ZotLit can prove that the image belongs to the same Annotation.
