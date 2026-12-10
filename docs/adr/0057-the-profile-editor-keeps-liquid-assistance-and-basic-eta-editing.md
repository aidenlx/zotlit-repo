# The Profile Editor keeps Liquid assistance and basic Eta editing

The Profile Editor gives frontmatter one text color and adds small Markdown hints while
keeping Liquid highlighting and assistance primary. Markdown hints color
heading, list, and quote markers in Note, Annotation, and the corresponding
Advanced source; body text keeps its normal size and weight. The implementation
uses existing language libraries and keeps the production bundle small.

Liquid keeps its token colors inside Markdown code spans and fenced code
blocks, where the template engine still evaluates it. The runtime `yaml` AST continues
to support source-preserving Profile edits; the CodeMirror YAML language and
Lezer YAML parser are removed to reduce the editor bundle.

Eta retains source editing, basic delimiter colors, Explorer insertion,
semantic completion, Template Hover, and rendering under the existing
JavaScript Templates gate.

The existing small Eta Lezer grammar supplies delimiter colors, pairing
context, and — together with the template contract rather than a JavaScript
tree — Eta semantic completion and Eta Template Hover, preserving the bundle
saving. The JavaScript parser, JavaScript syntax coloring, and full JavaScript context
analysis stay outside this editor support tier, trading full JS analysis for
better support of the default Liquid workflow and a smaller bundle. The Eta
render engine remains independent of the editor language support.

This extends the Profile Editor
contract in [ADR 0045](0045-the-profile-editor-is-a-dedicated-view-beside-the-markdown-view.md).

The implementation contract is [spec #1077](https://github.com/aidenlx/zotlit/issues/1077).

The docs TextMate grammar highlights Eta delimiters, escaped and raw output operators, and whitespace trim markers. It follows the parser's tag shape and keeps JavaScript unembedded so an unfinished block in one tag cannot swallow the template close. [Eta v4 parser](https://github.com/eta-dev/eta/blob/v4.0.0/src/parse.ts)
