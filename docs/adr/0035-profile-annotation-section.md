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

The built-in annotation sections live in TypeScript so Node can load the package source without a bundler's raw-import extension. The default Annotation Link uses Zotero keys so the passage can open on another computer, including in Zotero itself. The live annotation block resolves the current note through `this`, so it also shows annotations added after the note was written.

## Considered options

- **A designated global partial for the annotation template** (rejected): a section scoped to the Profile document travels inside the Pack and keeps the flat partial namespace ruling intact.
- **An optional section, with an absent one meaning the embedded default** (rejected): an absent Managed Block has visible meaning (a static body), while an absent annotation section would silently substitute hidden content.

## Annotation template data

A single Annotation render can read a citation lazily. Entries in a Note's annotation list omit that citation so listing annotations alone does not render them one by one. Keep storage IDs and raw position out of the template contract. The derived page and parent attachment key provide the navigation data.

The host resolves attachment paths and excerpt-image links because the database code does not have the host's storage context. In the standalone annotation path, the parent's note path stays unresolved to avoid resolving a Literature Note while building its annotation.

## Annotation storage forms

Validate the free-text shape before the rectangular shape, because the general validator strips extra keys and could otherwise accept a free-text position without its font data.

Treat the sort index as text because Zotero pads its components. [Zotero sort index](https://github.com/zotero/zotero/blob/9.0.3/chrome/content/zotero/xpcom/data/item.js#L4257-L4277)

## Stored Zotero colors

Map Annotation colors from the reader swatches and the Citavi import colors. Tag colors are a display overlay, so they do not affect the stored Annotation color. Unknown import colors can remain unnamed.

Keep separate palettes for note highlights and note text. Highlights use half opacity and serialize through Firefox as RGBA, while text uses opaque RGB. Accept legacy hex and normalize to the hue before selecting a name. The palettes share names while their actual hues differ. [Note editor palettes](https://github.com/zotero/note-editor/blob/20ce6e9505512e27c965d96221e8ac634f3d99be/src/core/schema/colors.js#L2-L22) [Note editor highlight serialization](https://github.com/zotero/note-editor/blob/20ce6e9505512e27c965d96221e8ac634f3d99be/src/core/schema/marks.js#L127)

Refuse a Profile document that is missing the required Annotation Section. A documentless Profile can use the bundled default because it has no document to validate.

Render Copy Citation through the same page-pinned citation path as `zt.citation`, from one Annotation Sources read. It never imports an Attachment. For annotation insertion, use the captured card and read its parent because a card from the Local API can arrive before Zotero writes its row to SQLite. Validate the captured database identity and data directory before using the excerpt. Require the destination to remain valid through preparation, and render only after the image outcome is durable. Cite the passage with its Durable Annotation Link so the inserted note does not depend on the current machine's file path.

Direct attachment links use the source filename and anchor to the page and Annotation when available. Return no link when the source path is unavailable. Direct links bypass Attachment Import, while the excerpt-cache fallback uses the destination note's attachment decision and queues approved copies. [Annotation rendering](../../packages/notes/src/desktop/template/annotation-render.ts)
