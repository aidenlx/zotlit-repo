# Hover popovers

Obsidian places a popover with no target in `activeDocument` each time it positions it, so the popover follows focus into another window. The base `HoverPopover` of `@zotlit/obsidian-kit/hover-popover.ts` keeps such a popover in its home document: override `homeDocument()` with the document of the view it hangs over, as the Mark Popup does; without one it stays in the document of its first placement. A popover with a target stands in the target's window.
