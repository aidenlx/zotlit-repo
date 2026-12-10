# A final Annotation Section supplies each Profile's annotation source

The accepted [#940 contract](https://github.com/aidenlx/zotlit/issues/940)
keeps one Profile document in a fixed order: YAML manifest, note source,
and Annotation Section. The exact unindented standalone line
`--- zotlit:annotation ---` starts the required section, which continues
to EOF and can be empty. Both sources use the Profile's language. This
makes the annotation definition distinct from the Managed Block, whose
position controls output in the note.

The parser splits the sources before Liquid or Eta runs. The header has
the same meaning inside Markdown fences and engine raw, comment, or code
regions. Missing, duplicate, and unknown section headers are errors,
including an explicit note header. Splitting consumes only the header
and its following line break, when present. It preserves surrounding
source bytes and LF or CRLF line endings, with ranges into the original
document for diagnostics and edits. Rendered-output conventions remain
separate. The note source retains zero or one Managed Block, its isolated
context, and its existing line-ownership rules.

Every Profile render binds `annotation` to its own Annotation Section.
The shortcuts, native Liquid render and Eta include calls, and calls
from shared partials use that source with isolated Annotation Root data.
Note creation, managed updates, direct insertion, and Imported Notes
therefore use the applicable Profile's source. The binding lasts for that
render alone; other Profiles and generic named-template rendering keep
their own lookup. A manifest partial named `annotation` is a validation
conflict with a rename hint. Other partial resolution stays unchanged.

Export preserves both sources and gathers their reachable shared partials,
including dependencies from the filename template. The local section
satisfies annotation calls. Generated, ejected, and converted documents
use this layout. The released-v2.1 converter retains its independent legacy
lookup and byte-verification baseline. Profile formats remain unreleased,
so this replaces the development format directly. Profile selection,
stamps, inheritance, preview safety, and JavaScript consent are unchanged.

Managed Block behavior remains as recorded in
[ADR 0028](0028-structural-block-tags-trim-by-line-ownership.md). The fixed
layout avoids a general multipart format and engine-aware boundary rules,
at the cost of reserving one exact document header everywhere in the source.

The default Annotation Link uses Zotero keys so the passage can open on another computer, including in Zotero itself.

## Considered options

- **A designated global partial for the annotation template** (rejected): a section scoped to the Profile document travels inside the Pack and keeps the flat partial namespace ruling intact.
- **An optional section, with an absent one meaning the embedded default** (rejected): an absent Managed Block has visible meaning (a static body), while an absent annotation section would silently substitute hidden content.

## Annotation template data

Keep storage IDs and raw position out of the template contract. The derived page and parent attachment key provide the navigation data.

Refuse a Profile document that is missing the required Annotation Section. A documentless Profile can use the bundled default because it has no document to validate.

Render Copy Citation through the same page-pinned citation path as `zt.citation`, from one Annotation Sources read. It never imports an Attachment. For annotation insertion, use the captured card and read its parent because a card from the Local API can arrive before Zotero writes its row to SQLite. Validate the captured database identity and data directory before using the excerpt. Require the destination to remain valid through preparation, and render only after the image outcome is durable. Cite the passage with its Durable Annotation Link so the inserted note does not depend on the current machine's file path.
