# Work Labels replace the graph node's text sprite

A node in Obsidian's graph is labelled by `GraphNode.getDisplayText()`, which returns the last segment of the node's id with a `.md` extension removed. For a Literature Note that is the file name, chosen for file identity rather than for reading at a glance, and for a Cited Work Node it is the Citation Key. Neither tells a researcher what the work is, so the graph is read by hovering rather than by looking.

ZotLit draws a **Work Label** instead: an Author Summary with the year on the first line, and the work's short title on a dimmed second line. A Literature Note and a Cited Work Node for the same work carry the same label, so node colour alone carries whether a note exists. The label is a per-view Display choice, off by default, turned on by the Citation Graph commands with the rest of their preset.

Label text is resident before render, not read during it. The render path is synchronous inside `requestAnimationFrame`, the Note Index holds paths and Zotero keys with no metadata, and reading an Item costs one prepared statement per Item. A cache inside the Graph Citations service holds the drawn works only — the Literature Note paths and Cited Work Nodes the adapter already computes — and fills during the existing render debounce.

## Considered options

- **One sprite carrying both lines through `getDisplayText()`.** A newline inside the returned string is free and reaches the stable prototype seam. It gives two lines of one style, where both lines compete for the eye and neither reads as the subject of the other. The hierarchy is the reason to draw a second line at all.
- **Patching `GraphNode.prototype.initGraphics`.** One patch for every graph, reached through a live node's constructor. It mutates a prototype ZotLit does not own, reaches other plugins' graphs, and needs a renderer guard on every call.
- **Repairing nodes from the renderer's frame callback.** Simple to reason about and pays for every node on every frame, forever.
- **Improving the file name instead.** A file name serves file identity and link text. Tuning it for the graph asks a researcher to satisfy two readers with one string.
- **Carrying display fields on the Citekey Resolution Snapshot.** The cheapest read shape, and it loads title and creators for every citekeyed Item in the library when the graph draws a far smaller set, and puts view presentation inside the Citation Index against the line ADR 0024 draws.

## Consequences

- A node's label and Obsidian's graph search no longer agree. The search box matches the file; the label is canvas text. ZotLit writes no creator name into a Literature Note, so a name read off a node finds nothing when typed into the search box. The how-to page states this.
