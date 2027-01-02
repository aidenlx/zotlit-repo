# @zotlit/protocol

Shared wire contracts for the Zotero companion and Obsidian plugin.

## Contracts

- `src/url.ts` — the unversioned `obsidian://zotlit/*` Public URI Links. After a change, regenerate `src/wire-format.test.ts` with `pnpm --filter @zotlit/protocol exec vitest run src/wire-format.test.ts -u` and review its diff.
- `src/obsidian-api.ts` — the typed `ObsidianApi` that the Companion calls on the plugin's Local Server. After a change, regenerate `src/obsidian-api.openapi.json` with `pnpm --filter @zotlit/protocol exec vitest run src/obsidian-api.test.ts -u` and review its diff.
- `src/companion-api.ts` — the typed `CompanionApi` that the plugin calls on the Companion. After a change, regenerate `src/companion-api.openapi.json` with `pnpm --filter @zotlit/protocol exec vitest run src/companion-api.test.ts -u` and review its diff.

See `GLOSSARY.md` for the compatibility vocabulary and transport boundaries.
