---
name: inlang-i18n
description: Word and define ZotLit UI messages in messages/*.json and read them through m.* calls. Use when adding or rewording a command name, label or notice, adding an input or a variant, or changing locale resolution.
---

# Inlang messages + JSON Language Packs

Use `messages/{locale}.json` as the source of truth. The Obsidian build compiles
those sources into a typed message facade and bundled English Language Pack;
the runtime interprets pack data synchronously.

## Project layout

- `project.inlang/settings.json` — Inlang project configuration, base locale,
  and locale list.
- `messages/{locale}.json` — shared message sources.
- `@zotlit/plugin-messages` — the generated Message facade
  (`@zotlit/plugin-messages/messages.ts`), the bundled English pack and the
  runtime. `packages/plugin-messages/scripts/language-pack-options.ts` filters
  the catalog.

When you run package tools directly, regenerate:

```sh
pnpm --filter @zotlit/plugin-messages generate:language-packs
```

## Adding or changing a message

1. Add or edit the key in `messages/en.json`. The docs site keeps its
   `docs_` messages in zotlit-site, and `pnpm lint:messages` refuses a `docs_` key here.
   Companion copy (Zotero preferences, menus, Database Status) goes under the
   nested `zotero` object, where a label, a tooltip or an access key is a leaf under its message. The plugin carries
   a `zotero.` message only when its catalog filter names it (the package guide above); the docs site carries every one.
2. Import `m` from the facade (the package guide names the import path) and keep named-input call shapes:

```ts
m.example_view_name();
m.example_filter_count({ shown: 3, total: 8 });
```

## English wording

Write the English string in `messages/en.json` first; every other locale translates it. Follow Obsidian's style guide, section "Terminology and grammar": sentence case, "select" for a pointer action, Obsidian's nouns, `→` in a navigation path, and the keyboard shortcut form. For a term or form that these rules leave open, read the current text from its source:

```sh
gh api "repos/obsidianmd/obsidian-help/contents/en/Contributing to Obsidian/Style guide.md" --jq .content | base64 -d
```

The public page is <https://obsidian.md/help/style-guide>. ZotLit adds these rules:

- **Zotero nouns.** Name a Zotero object as Zotero does: item, attachment, collection, library, citation. Write each as a common noun ("Zotero library").
- **Setting descriptions.** The first sentence says what the setting does. An optional second sentence gives the consequence or the default.
- **Proper nouns** stay in English in every locale: Zotero and Obsidian feature names, and citation key formats.
- **Voice.** Match the strings beside the new one in `messages/en.json`. Ask the user about a term that stays unclear, because a rename of a visible string costs more than the question.

## Inlang Message Format

### Simple messages

```json
{
  "hello_world": "Hello world",
  "greeting": "Good morning {name}!"
}
```

Variables use `{curlyBraces}`. Escape literal braces with `\\{` and `\\}` in
JSON.

### Variants

Wrap structured messages in an array:

```json
{
  "item_count": [
    {
      "declarations": ["input count", "local category = count: plural"],
      "selectors": ["category"],
      "match": {
        "category=one": "There is one item.",
        "category=*": "There are {count} items."
      }
    }
  ]
}
```

Declarations run in source order:

- `input name` declares a facade input.
- `local result = source: formatter` derives a local value.
- Formatter options are `key=value`; `$inputName` references another input.

Matching is evaluated in source order. Use literal matches where needed and
`*` as the catch-all.

The formatters in use are `plural` and `number`: `rg 'local .*: number' messages/en.json` finds examples. A date or a time is an input that holds text from `@zotlit/obsidian-kit/date-text.ts`, so that it follows the Date format and the 24-hour choice of Obsidian.

## Locale behavior

Locale resolution and the packs follow the terms **Locale Alias** and
**Language Pack** of the Obsidian i18n glossary, and the Obsidian Plugin
glossary → Localization gives ZotLit's base locale and aliases, and when a
start reads the pack ([GLOSSARY-MAP.md](../../../GLOSSARY-MAP.md) lists both).
Canonical locale names follow Inlang (`zh-CN`).

A message that asks for a pack must show in the language of Obsidian without the
Resource Pack. Name the pack in its English text ("ZotLit Resource Pack" or
`{pack}`), and `main.js` holds it in each locale. A text that names no pack but
shows beside such a message, such as a button, or before the pack is read, needs
its key in `TARGET_LOCALE_MESSAGE_PREFIXES` in the `language-pack-options.ts` of
each plugin that shows it. Add the surface to
`apps/obsidian/src/pack-prompts.test.ts`.
