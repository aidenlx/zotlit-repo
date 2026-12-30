# @zotlit/ui

The headless parts of ZotLit and ZotLit Reader: structure, ARIA, keys and pointer, with state as `data-*` attributes. Each plugin draws them with its own skin, `zt:` in `packages/obsidian-kit` and `zpr:` in `packages/pdf-reader`.

- **No class and no text of its own.** A part takes both from its caller. A `zt:` or `zpr:` string here reaches the bundle of the other plugin, and `pnpm check:bundle` then fails.
- **State names** are those of Base UI: `packages/pdf-reader/DESIGN.md` → Components.
- **A part arrives with its first user**, with its own entry in `exports`. Logic that only the reader uses stays in the reader.
- **Import from `react`.** ZotLit Reader runs the part on Preact, so a `*.test.tsx` file runs on both.
