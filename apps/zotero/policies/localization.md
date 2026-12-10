# Localization

- **Attributes are structure**: a label, a tooltip, or an access key is a nested leaf under the message (`{ "label": "…", "tooltiptext": "…" }`), never a suffix on the key.
- **Menu labels use Title Case**, matching Zotero's own menus (`Add Note`, `Export Items…`), the one exception to the sentence case in `/inlang-i18n`. Notice, progress-window and status copy stays sentence case.
- Menu labels name the **Literature Note** / **Imported Note** vocabulary (see `apps/obsidian/GLOSSARY.md`), never bare "note". Entries inside the ZotLit submenu omit "in Obsidian" — the submenu scopes them; entries appended flat to Zotero's own menus keep it.
