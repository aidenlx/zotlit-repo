# Menus and popovers are Obsidian's own primitives

Every menu and popover ZotLit shows is Obsidian's own `Menu` or popover, built imperatively from presentation data and shown from the gesture that opened it. This holds inside a Preact tree as much as in vanilla DOM: the Annotation View's toolbar, its Attachment picker, and an Annotation card's colour and tag menus each call an action that builds a `Menu`, the same way the card's overflow menu and the pane menu already did.

No headless menu or popover library is used anywhere.

One kind of content stands outside that rule: a menu that filters as the user types. `Menu.addItem` takes a label and a callback, so a `Menu` holds no text input and no tickable row. Obsidian's own Bases properties menu is the proof — it builds its own element, its own dismissal and its own keyboard engine, and reaches for `Menu` nowhere. A menu of that kind is hand-built on Obsidian's own popover: `PinnedPopover` (`components/pinned-popover.tsx`) holds a `HoverPopover` open as the Mark Popup does, and Obsidian's `Scope` holds the keys. The Chooser, the Query View's toolbar popovers and its Results menu stand on it.

## Considered Options

- **A headless menu library dressed in Obsidian's classes** (rejected): the popup has to wear Obsidian's `.menu` class to inherit theme chrome, which puts it in a cascade fight with the app's own `.menu` rules.
- **Winning the cascade fight** (rejected): it leaves ZotLit permanently tracking two `.menu` properties Obsidian may change in any release, and leaves the second positioning engine and portal in place.
- **Obsidian's own `Menu`** (chosen): Obsidian owns placement, viewport clamping, dismissal, theme, chrome, and the window the gesture came from.

## Consequences

- A native `MenuItem` carries no tooltip, so a blocked entry states its reason in a `setIsLabel(true)` line beside it — `menus.ts` for the Follow Mode's pin, `actions.tsx` for the card's delete.
- ZotLit uses no HTML popover or top layer in Obsidian. An element in the top layer paints over everything on the body at any z-index, so Obsidian's tooltips, notices, menus and modals fall behind it, and each of those would need a workaround. `PinnedPopover` stays on the body at the menu layer: tooltips stand over it, and it stands over a modal.
