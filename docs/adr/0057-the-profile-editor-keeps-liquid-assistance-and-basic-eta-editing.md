# The Profile Editor keeps Liquid assistance and basic Eta editing

The Profile Editor gives frontmatter one text color and adds small Markdown hints while
keeping Liquid highlighting and assistance primary. Markdown hints color
heading, list, and quote markers in Note, Annotation, and the corresponding
Advanced source; body text keeps its normal size and weight. The implementation
uses existing language libraries and keeps the production bundle small.

The runtime `yaml` AST continues
to support source-preserving Profile edits; the CodeMirror YAML language and
Lezer YAML parser are removed to reduce the editor bundle.

Eta retains source editing, basic delimiter colors, Explorer insertion,
semantic completion, Template Hover, and rendering under the existing
JavaScript Templates gate.

The JavaScript parser, JavaScript syntax coloring, and full JavaScript context
analysis stay outside this editor support tier, trading full JS analysis for
better support of the default Liquid workflow and a smaller bundle. The Eta
render engine remains independent of the editor language support.

This extends the Profile Editor
contract in [ADR 0045](0045-the-profile-editor-is-a-dedicated-view-beside-the-markdown-view.md).

The implementation contract is [spec #1077](https://github.com/aidenlx/zotlit/issues/1077).
