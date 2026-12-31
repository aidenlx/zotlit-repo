# Verify outbound HTTP notifications

When the plugin's job is to send something (the notify feature POSTs events to Obsidian),
inspecting internal state is insufficient — prove the bytes leave Zotero.

Run the capture in the guest of a paired walk: its Zotero and Obsidian share the guest's
loopback, and the guest's Obsidian already serves the port that the notify URL names. Run each
`zotero-rdp.ts` call as the `Paired Zotero:` command prints it.

1. **Save the URL** — `'Zotero.Prefs.get("extensions.zotlit.notify-url", true)'`.
2. **Start the server** on a free port of the guest, such as `39191`:

   ```bash
   docker exec -d <container> sh -c 'node apps/zotero/scripts/debug/capture-server.ts 39191 > /results/capture.log 2>&1'
   docker exec <container> cat /results/capture.log
   ```

   Done when the log prints `capture server listening`.
3. **Point the plugin at it** —
   `'Zotero.Prefs.set("extensions.zotlit.notify-url", "http://127.0.0.1:39191", true)'`.
4. **Trigger** the behaviour through `zotero-rdp.ts`. Opening a reader sends `reader/active`:
   `'await Zotero.Reader.open(<attachment item id>).then((r) => r?.tabID)'`. Read `/results/capture.log`
   (`results` of `.scratch/walk/current.json` on the host). An empty log means the plugin did not
   dispatch: check prefs, enablement flags, and observer registration.
5. **Restore** the saved URL with `Zotero.Prefs.set`. `mise run walk stop` ends the server with the
   guest.
