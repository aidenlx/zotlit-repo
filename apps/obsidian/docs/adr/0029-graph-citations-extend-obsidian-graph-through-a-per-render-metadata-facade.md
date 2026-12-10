# Graph Citations extend Obsidian's graph through a per-render metadata facade

Graph Citations add citation edges and Cited Work Nodes to Obsidian's own global and local graph views instead of shipping a separate ZotLit graph view. For each live graph leaf, ZotLit wraps the engine's render call and, for that one synchronous call, gives the engine a metadata-cache facade whose resolved and unresolved link maps carry the citation edges from the Citation Index. The engine's own narrowing, orphan sweep, "Existing files only" row, search, groups, hover highlight, and active-note following then apply to citation edges unchanged. A second wrapper on the renderer's data hand-off colors Cited Work Nodes that carry no user group color. Cited Work Node callbacks provide citation-specific actions, including creating a Literature Note. Existing file nodes keep native colors and interactions unless the user selects a graph control or color group.

The facade lives only inside one render call on one engine instance. Nothing else in the application observes it, which is what separates this from patching the app-wide metadata cache.

## Considered options

- A separate ZotLit graph view with a captured renderer class keeps every native control (search, groups, depth, following) to be rebuilt, and asks researchers to learn a second graph.
- Wrapping only the renderer's data hand-off runs after local narrowing, so depth and direction in the local graph never traverse a citation edge and the orphan sweep ignores them.
- Patching the app-wide metadata cache reaches every consumer of links (backlinks, search, publish) and cannot be scoped to one view.

## Consequences

- Every touched surface is undocumented Obsidian runtime behaviour verified against 1.13.4; the wrapper must guard each access, degrade to a message when the Graph core plugin is unavailable, and be re-verified when the minimum app version moves.
- The render wrapper depends on the engine reading its app reference once at the top of render; the edge tint proxy depends on the link sprite lifecycle. The Work Label wrapper also depends on the node text sprite lifecycle: `initGraphics` builds text lazily, `clearGraphics` destroys it, and render assigns its style on font changes. Also verify the renderer's `fTextShowMult` text-fade term: native opacity is `clamp(log2(scale) + 1 - fTextShowMult, 0, 1)`, and the title fades over the following octave. An absent or nonfinite fade term logs a warning and uses zero. Verify `getHighlightNode()` and the visible container's `updateTransform` hook, which updates title alpha before child transforms. These are the re-verification points.
- Each graph view owns its selected options. Citation Graph commands apply their preset to the target view; separately opened ordinary graphs start from ordinary defaults. View restoration preserves each graph’s options; native bookmarks capture and restore global graph options. This requires isolation from Obsidian's shared global graph options.

## Native defaults and explicit presentation choices

"Color citation links" and "Citation popover" are independent per-view controls, both off by default.

## Literature Notes Group and shortcut

Literature Note colors belong to ordinary graph color groups. The Citation Graph shortcuts enable link coloring and citation popovers and add the Literature Notes Group.

These choices make group removal effective and keep citation presentation under explicit user control. They replace the earlier automatic Literature Note coloring and shared global preset persistence decisions.
