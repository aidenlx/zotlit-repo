---
name: valibot
description: "Valibot schemas. Use when writing or changing a Valibot schema, or moving a schema from Zod to Valibot."
---

# Valibot

Valibot decodes protocol actions and HTTP routes in this repository. A `zotlit:*` Obsidian CLI command decodes its parameters with Effect Schema. [Input validation](../../../policies/input-validation.md) gives the schema rules for both.

Check an API before you use it:

- **Signatures and JSDoc:** `dist/index.d.mts` of the installed `valibot` package. Resolve it from the workspace you change.
- **Guides and API pages:** `https://valibot.dev/llms.txt` lists every page as Markdown. Any documentation URL serves Markdown when its trailing `/` becomes `.md`, such as `https://valibot.dev/guides/pipelines.md`.

`valibot` is in the `pnpm-workspace.yaml` catalog: add `"valibot": "catalog:"` to the package's `package.json`, then run `pnpm install`.
