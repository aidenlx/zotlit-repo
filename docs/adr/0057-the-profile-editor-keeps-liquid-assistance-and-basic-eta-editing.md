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

## Shared editor adapters

A New partial action
waits for the host's answer and discards the edit if resolution fails
or the document text has changed. Rank shared suggestions in the core so the hosts show
the same order.

### Popup keys, signatures, and template suggestions

In an otherwise empty call, pass `zt` by name for Liquid `render` because
it opens an isolated scope. Liquid `include` shares the caller's scope.
An Eta `include` receives `zt` as its second argument. Retain authored
arguments and the opening quote style.

Read custom fields through the editor model for each source revision.
A newer revision or editor disposal interrupts the old read. Leave the
custom key list empty while that read runs or if it fails.

Apply an external value during layout, before another key can arrive,
so an owner echo cannot overwrite newer typing.

### Native completion, window migration, and popup keys

Attach Obsidian's window-migration listener to CodeMirror's scroller.
Obsidian uses a CSS animation to signal the move. CodeMirror rewrites its
outer class attribute and can remove the animation class. The scroller's
class stays in place. A closed popover can delay the signal until the editor
is visible. On focus, update the editor root before CodeMirror measures
the caret in the new window.

Place expression tooltips in the containing popover surface or the current
window's document body. The popover surface keeps clicks inside the popover
and lets tooltips extend past its scrolling content. Place after attachment
and after a window move. Defer the configuration to a microtask because
CodeMirror plugins cannot dispatch during construction or updates. Placing
the tooltip during the focus event can interrupt CodeMirror's caret handling.

A field popup takes a native Scope while it is visible and the field has
focus. Obsidian handles keys before the editor in each window. Parent the
Scope to the app Scope so unrelated hotkeys still work.

### Native popovers in editor fields

Move native target listeners before the previous target's mouseout handler can cancel the original enter timer. Hover tests supply synthetic boxes because happy-dom performs no layout, and use the new pointer coordinates for the mouseout and mouseover handoff.

Read the localized Liquid tag descriptions at use time so hover and Completion follow the active Language Pack.
