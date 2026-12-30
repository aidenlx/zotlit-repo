# Hover popovers

Obsidian places a popover with no target in `activeDocument` each time it positions it, so the popover follows focus into another window. The base `HoverPopover` of `@zotlit/obsidian-kit/hover-popover.ts` keeps such a popover in its home document: override `homeDocument()` with the document of the view it hangs over, as the Mark Popup does; without one it stays in the document of its first placement. A popover with a target stands in the target's window.

A popover that stays open until the user or its owner closes it is a `PinnedHoverPopover` of `@zotlit/obsidian-kit/pinned-hover-popover.ts`: it takes the keys, a step of Android Back and the press outside, and gives the focus back. It has no look, so both plugins build on it. A feature of ZotLit uses `PinnedPopover`, the component over it, and the core of ZotLit Reader asks its host with `ReaderHost.popover`.
