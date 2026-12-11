---
name: fumadocs-page-tree
description: |
  Structure a Fumadocs page tree — content folders, meta.json, slugs, sidebar. Use when adding,
  moving, or reordering doc pages under a content directory, editing a meta.json, creating
  sidebar sections (folder groups, clickable section headers), or controlling sidebar expansion.
---

# Fumadocs page tree

Page URLs and the sidebar both derive from the content directory layout plus per-folder `meta.json`. This file holds the traps. Read the rest in the `fumadocs-core` package that the docs site installs: `dist/source/plugins/slugs.js` (slugs) and the `src/source/page-tree/builder.ts` region of its `dist/dynamic-*.js` (the `pages` entries: groups, separators, links, `...`, `z...a`, `...dir`, `!item`). The fields that `meta.json` takes here are `metaSchema` in `zotlit-site/content.config.ts`. Sidebar expansion (`defaultOpenLevel`, `defaultOpen`, `collapsible`) is `SidebarFolder` in `fumadocs-ui/dist/components/sidebar/base.js`; `fumadocs-ui` resolves to `@fumadocs/base-ui` (the docs site's `package.json`). The conventions page is `https://fumadocs.dev/docs/headless/page-conventions`.

## Slugs

- A parenthesized folder `(name)/` is **slug-transparent**: stripped from slugs, so children keep parent-level URLs. Use it for sidebar-only grouping.
- Each URL may appear once in the entire tree — duplicates are an error by design.

## meta.json

- `pages` is **exhaustive**: once present, unlisted items are dropped unless `...` appears. Use an explicit array to pin sidebar order.
- `"root": true` makes a root folder: rendered as layout tabs, and only the active root's items are visible.

## Clickable section header (folder index)

A folder containing an `index` page attaches it as the folder's own link: the header becomes clickable and the index leaves the child list.

- Keep `pages` free of `"index"` — the index auto-resolves. Listing it demotes the folder to a plain label with the index as an ordinary child row (`builder.ts` deletes `node.index` when `pages` claims it).
- `pagesIndex` overrides which page (or `[Text](url)` link) serves as the folder's index.
- Slug-transparent group + index composes into "section header linking to a parent-level URL": `(intro)/index.mdx` gives a clickable **Intro** header → `/docs`, with siblings like `(intro)/install.mdx` → `/docs/install`.
