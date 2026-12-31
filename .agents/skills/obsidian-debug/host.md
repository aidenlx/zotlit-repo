# Host check

A host check drives the host's Obsidian: the maintainer's own app, on the maintainer's screen. It
is for a problem that shows only there, such as a macOS window, focus or GPU rendering behaviour,
and for `pnpm ui-diff`.

## Before you start

1. **Container first.** Show that a Run Container does not reproduce the problem: a guest of
   [the Debug Loop](SKILL.md) where the same probe passes. Skip this for `pnpm ui-diff` and for
   a docs image of `/docs-screenshot`, which reproduce no problem.
2. **Maintainer's yes.** Ask the maintainer for this host check: name the check, why the Run
   Container cannot show it, and how long it holds the app. Done when the maintainer says yes for
   this task.
3. **Override.** When a vault command or `pnpm ui-diff` refuses an agent, its refusal names the
   variable that allows a host check: set it for the commands of this check only.

## Vault setup, once per worktree

On the host, make every Obsidian CLI call through `packages/scripts/scripts/obsidian-cli.ts`
(written `obsidian-cli.ts` below), from the repo root: the `obsidian` binary can miss the end of a
reply on macOS and wait until killed. Its sibling `obsidian-vault.ts` manages the Development
Vault.

1. Run `obsidian-cli.ts version`. It must print Obsidian's version.
2. Read `obsidian-cli.ts --help`, `obsidian-vault.ts --help`, and the `<command> --help` of each
   vault command before you use it.
3. Run `obsidian-vault.ts check`. Vault setup is complete when the command succeeds. Follow its
   recovery instructions when it fails.
4. Build the plugins, then run `obsidian-vault.ts open --inactive`, so the vault window opens
   behind the app that has focus:

   ```bash
   pnpm exec turbo run build:dev --filter=@zotlit/obsidian --filter=@zotlit/reader
   ```

   It copies ZotLit and the reader into the vault, and works on a fresh worktree. `open`
   installs the Resource Pack, the Reader Pack and the Pandoc Pack disabled, the state that they
   work in. An edit to the Fixture Spec or its vault-page assets reaches the vault at the next
   `open`.

## Loop

Take the host desktop's Exclusive Hold for the check: wrap it in `pnpm desktop-slot run -- …` (a
script of the check, or `sleep 86400` as a background task while you make the calls);
`pnpm desktop-slot --help` has the exit codes. When the hold ends with exit 76, report that the
check yielded, and hold the slot again after that run. End the check with
`pnpm desktop-slot status`, which prints each holder as `pid <pid> (<command>) in <worktree>`, then
`pnpm desktop-slot evict <pid>` with the pid of the line that names this worktree; a script of the
check ends by itself.

Run the calls of [the Debug Loop](SKILL.md#loop) on the host: `obsidian-cli.ts` from the repo
root with no `docker exec`, `<id>` from `obsidian-vault.ts id`, and screenshots saved inside the
workspace (`dev:screenshot` needs an absolute path). Confirm the vault first:
`--code 'app.vault.adapter.basePath'` prints the Development Vault path that
`obsidian-vault.ts open --help` gives as its default.

- **Rebuild** — the build of Vault setup step 4. Prefix it with `ZT_VAULT_CASE=<case>` to copy
  into a Vault Case vault, such as `upgrader`. Hot Reload loads each bundle the moment it lands,
  so check the base build before the first rebuild.
- **Reload** — `obsidian-cli.ts vault=<id> plugin:reload id=zotlit`. A leaf or embed open across
  the reload keeps the old build's DOM: run `leaf.rebuildView()` on each ZotLit leaf or the note
  holding the embed, or open a fresh one.

A host window that the maintainer covers or minimizes is throttled, and focus stays with the
maintainer's app: read Hidden window and Focus without the OS of [gotchas.md](gotchas.md).

## Teardown

After you release the hold, close what the check opened, in this order:

1. `pnpm fixture stop` — closes a Paired Zotero that `pnpm fixture open` left running.
2. Remove the Development Vault as `obsidian-vault.ts remove --help` says.
