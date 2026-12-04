---
name: inlang-i18n
description: "Word and define ZotLit UI messages in the Inlang Message Format and consume them through the generated JSON Language Pack facade. Use when editing messages/*.json, wording a command name, label or notice, adding interpolation or variants, changing locale resolution, or working with m.* calls."
---

# Inlang messages + JSON Language Packs

Use `messages/{locale}.json` as the source of truth. The Obsidian build compiles
those sources into a typed message facade and bundled English Language Pack;
the runtime interprets pack data synchronously.

## Project layout

- `project.inlang/settings.json` — Inlang project configuration, base locale,
  and locale list.
- `messages/{locale}.json` — shared message sources.
- `@zotlit/plugin-messages` — the generated Message facade, the bundled English
  pack and the runtime. [Its guide](../../../packages/plugin-messages/AGENTS.md)
  names the generator, the import paths, the catalog filter, and when Turbo and
  the app build regenerate the files.

Generated files are gitignored. When you run package tools directly, regenerate:

```sh
pnpm --filter @zotlit/plugin-messages generate:language-packs
```

## Adding or changing a message

1. Add or edit the key in `messages/en.json`. Use `snake_case`; keys prefixed
   `docs_` belong only to the docs site and are excluded from plugin artifacts.
   Companion copy (Zotero preferences, menus, Database Status) goes under the
   nested `zotero` object: [Localization](../../../apps/zotero/policies/localization.md) gives
   the attribute shape and Fluent ID mapping; [English wording](#english-wording) covers Title Case. The plugin carries
   a `zotero.` message only when its catalog filter names it (the package guide above); the docs site carries every one.
2. Import `m` from the facade (the package guide names the import path) and keep named-input call shapes:

```ts
m.example_view_name();
m.example_filter_count({ shown: 3, total: 8 });
```

Input-free messages are functions with no arguments. Input-bearing messages
take one object whose required properties come from `input` declarations.

## English wording

Write the English string in `messages/en.json` first; every other locale translates it. Follow Obsidian's style guide, section "Terminology and grammar": sentence case, "select" for a pointer action, Obsidian's nouns, `→` in a navigation path, and the keyboard shortcut form. For a term or form that these rules leave open, read the current text from its source:

```sh
gh api "repos/obsidianmd/obsidian-help/contents/en/Contributing to Obsidian/Style guide.md" --jq .content | base64 -d
```

The public page is <https://obsidian.md/help/style-guide>. ZotLit adds these rules:

- **Zotero nouns.** Name a Zotero object as Zotero does: item, attachment, collection, library, citation. Write each as a common noun ("Zotero library"). Product terms come from [Vocabulary](../../../policies/vocabulary.md).
- **Companion menu labels** use Title Case, as Zotero's menus do ([Localization](../../../apps/zotero/policies/localization.md)).
- **Notices.** A notice is one sentence that ends with a period. Use the past tense for finished work (`"Zotero database refreshed."`) and the present continuous with the ellipsis character (U+2026) for work in progress (`"Refreshing Zotero database…"`).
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

### Supported formatters

| Formatter | Runtime |
| --- | --- |
| `plural` | `Intl.PluralRules` |
| `number` | `Intl.NumberFormat` |
| `datetime` | `Intl.DateTimeFormat` |

Examples:

```json
{
  "price": [
    {
      "declarations": [
        "input amount",
        "input currency",
        "local formatted = amount: number style=currency currency=$currency"
      ],
      "match": { "formatted=*": "Price: {formatted}" }
    }
  ],
  "event_date": [
    {
      "declarations": [
        "input date",
        "local formatted = date: datetime dateStyle=long timeZone=UTC"
      ],
      "match": { "formatted=*": "Date: {formatted}" }
    }
  ]
}
```

Use an explicit `timeZone` when output must be stable across environments.

Markup, unknown declarations, unknown expressions, and unknown formatters are
rejected by the compiler.

## Locale behavior

Locale resolution, the base pack and the downloaded packs follow the terms
**Locale Alias** and **Language Pack** of the Obsidian i18n glossary, and the
Obsidian Plugin glossary → Localization gives ZotLit's base locale and aliases
([GLOSSARY-MAP.md](../../../GLOSSARY-MAP.md) lists both). Canonical locale names
follow Inlang (`zh-CN`).
