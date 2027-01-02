# @zotlit/protocol

Shared wire contracts for the Zotero companion and Obsidian plugin.

## Protocol version

`src/version.ts` exports `PROTOCOL_VERSION`, a hand-bumped integer for the
**HTTP** wire format. The `obsidian://zotlit/*` URL transport is unversioned and
permanent — see `GLOSSARY.md`.

After changing an HTTP wire shape (`src/notify.ts`, `src/note-status.ts`,
`src/file-download.ts`, `src/paper-details.ts` or the `*RequestSchema` bodies in `src/url.ts`):

1. Update `src/http-surface.json`, and review its diff:

   ```sh
   pnpm --filter @zotlit/protocol exec vitest run src/wire-format.test.ts src/http-surface.test.ts -u
   ```

2. Commit, then compare it with the latest plugin and Companion releases. The
   check says whether the change in the file needs a bump of `PROTOCOL_VERSION`:

   ```sh
   pnpm lint:format-versions
   ```
