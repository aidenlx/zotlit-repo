# DevTools over CDP

`packages/scripts/scripts/obsidian-cdp.ts` (written `obsidian-cdp.ts` below) reaches Obsidian
over the Chrome DevTools Protocol: console-style `eval` with top-level `await`, any raw CDP
method, and a full DevTools URL. Its `--help` is the contract — commands, window selection,
the launch command, and main-process scope.

1. **Contract** — run `obsidian-cdp.ts --help`. Done when you know which target holds the
   state: the main process, a vault's main window, or a popout or settings window.
2. **Main process** — use `--main`, which needs no relaunch. Skip to step 5.
3. **Debugging port** — the guest's Obsidian serves CDP already: run each `obsidian-cdp.ts`
   call in the guest, as `docker exec <container> node packages/scripts/scripts/obsidian-cdp.ts …`,
   with `--vault <id>`: the guest also opens a `bootstrap-vault` window.
   In a [host check](host.md), the maintainer's Obsidian has no debugging port: ask the maintainer
   before you quit and relaunch it with the port. Done when `obsidian-cdp.ts windows` lists the
   windows.
4. **Target** — pick the window from the `windows` list. Done when an `eval` of
   `app.vault.adapter.basePath` (or `document.title` for a settings window) names the window
   you mean.
5. **Inspect** — agent-browser runs on the host and reaches the host's port only, so attach it
   in a host check. Before you attach it, run `agent-browser skills get electron`.
6. **Restore** — once the work is done, close every door you opened: an open inspector or
   debugging port lets any local process drive Obsidian.
   - After `--main`, close the main-process inspector:
     `obsidian-cli.ts --code 'require("@electron/remote").require("inspector").close()||"closed"' vault=<id>`.
     Done when it prints `=> closed`.
   - After a relaunch with the debugging port in a host check, start Obsidian normally again.
     Done when `obsidian-cdp.ts windows` reports no endpoint.
