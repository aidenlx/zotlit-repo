# The Companion hand-injects chrome only where Zotero offers no registry

Every Companion UI surface until now went through a Zotero plugin registry —
`MenuManager`, `ItemTreeManager`, `Reader.registerEventListener`,
`PreferencePanes` — and `main.ts` recorded that no subsystem needed
window-scoped teardown. The Database Status control breaks that: Zotero
exposes no registry for a standalone item-pane sidenav button, so the
Companion builds a `toolbarbutton` with `document.createXULElement` and
appends it into `#zotero-view-item-sidenav` itself. The rule this sets is
narrow — use a registry wherever one exists, hand-inject only where none
does, and own the node's removal on disposal.

## Considered Options

- **`Zotero.ItemPaneManager.registerSection`**, the only sanctioned route to a
  sidenav button. It forces a real item-pane section body with per-item render
  hooks, and places the button inside the sidenav's `_buttonContainer`, where
  pin, drag, reorder and order-persistence all act on it. Database freshness
  is a window-level fact with no item to render, so the section would have
  existed solely to earn its button.
- **A `toolbarbutton` in `#zotero-tabs-toolbar`**, beside the sync button.
  Also hand-injected, so it concedes the same rule while giving up adjacency
  to Locate — the control this one is modelled on.
- **No control at all**, leaving the checkpoint invisible and the stale-data
  how-to reachable only from the docs site.

## Consequences

- The node is appended as a `.pin-wrapper` sibling **outside**
  `_buttonContainer`, mirroring where Zotero puts its own Locate button. Every
  pin, drag, reorder and persist loop is scoped to `_buttonContainer`, so none
  of them enumerate it. Injecting inside that container would silently occupy
  a slot in the reorder index.
- The button styles itself with `class="btn"`, `custom="true"` and two inline
  CSS custom properties, so the Companion still ships no stylesheet. This
  depends on core SCSS that is not plugin API; a Zotero redesign of the
  sidenav would break the look before it breaks the function.
- Injection is verified live over RDP rather than in Vitest. A fake faithful
  enough to prove placement would have to reproduce `connectedCallback`,
  `.pin-wrapper` layout and `render()`'s selector passes, and would then be
  testing the fake.

## Literature Note column

The item list holds an in-memory set of Indexed Keys. On successful status fetch, replace the set and repaint the registered column. Each successful reply replaces the key set in arrival order: although a background reply that started before a manual refresh and arrives after it could replace the manual result, the receiver reads keys at answer time (after `whenIndexed`), so a stale replacement would need an index change between two answers plus reversed completion order over loopback, which no normal workflow causes. Rejected: a request counter that applies only the newest request, because an older success would be lost whenever a newer refresh fails. [Note status response order](https://github.com/aidenlx/zotlit-repo/issues/94)
