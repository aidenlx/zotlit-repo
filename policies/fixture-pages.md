# Fixture pages

A change that adds or changes user-visible behaviour adds or updates a committed
Fixture Vault page in `packages/scripts/lib/fixture/vault-pages/`. Cover each case
the behaviour handles, including edge cases, and state the expected outcome
beside each case.

## Registration

1. Put the page and its supporting vault files under `vault-pages/` at their
   intended vault-relative paths.
2. Add required Zotero data to `packages/scripts/lib/fixture/spec.ts`.
3. State the setup on the page: a Vault Case or Scope Case other than the default, the
   settings to turn on, and a Paired Run when the cases need one.
4. Exercise the page in the Fixture Vault of a new guest of `/obsidian-debug`: each
   guest builds the Fixture from the files of its start.

## Review

Match each case in the change to a case on a committed page, including edge
cases. Check that each expected outcome is beside its case and the Fixture build
includes the page and its data.
