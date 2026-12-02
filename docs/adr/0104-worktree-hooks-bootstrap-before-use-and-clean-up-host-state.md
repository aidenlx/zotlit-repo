# Worktree hooks bootstrap before use and clean up host state

Worktrunk creates a worktree from Git, so git-ignored files stay in the
primary worktree. The project's blocking `pre-start` hook trusts Mise,
runs the same bootstrap as a fresh clone, then copies the environment
files that `.worktreeinclude` lists with `wt step copy-ignored`.
Dependencies, message types and environment files are in place before the
agent's first command. A background hook could let the first command run
before those files exist.

Before removal, the project's `pre-remove` hook stops the Paired
Zotero for that worktree's Fixture. This releases the files the worktree
is about to lose. A failure prints a recovery command. The hook then
unregisters and removes the debug vault so the host's vault list has no
entry for a deleted path. The vault script uses the running Obsidian
instance when available and otherwise edits the offline registry. It
leaves a closed instance closed. Each cleanup command allows removal
to proceed if cleanup fails.

The ignore rules keep session probes and generated fixtures in
`.scratch/` and keep per-worktree development vaults out of Git. The
optional video workbench is a separate private clone under `video/`.

Initialization generates the Message facade for editors. Turbo generates
the inputs again for tasks that read them, while the docs Vite lifecycle
owns its collections and messages. The Fixture expects the dev bundles
already built by its pnpm command. Throw after yargs validation so it
cannot dispatch a rejected command. Once its failure handler reports
the error and sets the exit code, consume the throw.
