# Localization

- **ID mapping**: `zotero.menu_item_open.label` emits `zotlit-menu-item-open` with the Fluent Attribute `.label`. The message segment converts snake case to kebab case and takes the `zotlit-` prefix; the build owns the prefix, so a key never spells it. A plain string, or a `value` leaf beside attributes, is the message value.
- **Attributes are structure**: a label, a tooltip, or an access key is a nested leaf under the message (`{ "label": "…", "tooltiptext": "…" }`), never a suffix on the key.
- **Variants**: use the array-wrapped complex form with `declarations`, `selectors`, and `match`. A `count: plural` local becomes Fluent's implicit CLDR selection on `$count`.
- **Menu labels use Title Case**, matching Zotero's own menus (`Add Note`, `Export Items…`), the one exception to the sentence case in `/inlang-i18n`. Notice, progress-window and status copy stays sentence case.
- Menu labels name a note in Obsidian with the **Literature Note** / **Imported Note** vocabulary (see `apps/obsidian/GLOSSARY.md`), never a bare "note"; a bare "Note" names a Zotero note, as Zotero's own menus do (`Import Child Notes`, `Copy Note Key`). An entry appended flat to Zotero's own menus that acts in Obsidian keeps "in Obsidian"; inside the ZotLit submenu, which scopes its entries, `src/menus/labels.test.ts` refuses the English phrase.
