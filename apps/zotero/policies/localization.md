# Localization

- **ID mapping**: `zotero.menu_item_open.label` emits `zotlit-menu-item-open` with the Fluent Attribute `.label`. The message segment converts snake case to kebab case and takes the `zotlit-` prefix; the build owns the prefix, so a key never spells it. A plain string, or a `value` leaf beside attributes, is the message value. One level of attribute nesting only.
- **Attributes are structure**: a label, a tooltip, or an access key is a nested leaf under the message (`{ "label": "…", "tooltiptext": "…" }`), never a suffix on the key.
- **Variants**: use the array-wrapped complex form with `declarations`, `selectors`, and `match`; every selector level needs a `*` catch-all or the build fails. A `count: plural` local becomes Fluent's implicit CLDR selection on `$count`.
- **Menu labels use Title Case**, matching Zotero's own menus (`Add Note`, `Export Items…`), the one exception to the sentence case in `/inlang-i18n`. Notice, progress-window and status copy stays sentence case.
- Menu labels name the **Literature Note** / **Imported Note** vocabulary (see `apps/obsidian/GLOSSARY.md`), never bare "note". Entries inside the ZotLit submenu omit "in Obsidian" — the submenu scopes them; entries appended flat to Zotero's own menus keep it.
