# Verify outbound HTTP notifications

When the plugin's job is to send something (the notify feature POSTs events to Obsidian),
inspecting internal state is insufficient — prove the bytes leave Zotero.

Run the capture server on the port of the plugin's notify URL pref. Its default is in
[prefs.js](../../../apps/zotero/addon/prefs.js).

```bash
node apps/zotero/scripts/debug/capture-server.ts <port> > .scratch/capture.log 2>&1 & echo "pid $!"
until rg -q "listening" .scratch/capture.log; do sleep 1; done
```

Trigger the behaviour via `zotero-rdp.ts` and read `.scratch/capture.log`. An empty log means
the plugin did not dispatch (check prefs, enablement flags, and observer registration).

Stop the capture server you started when done: `kill <pid>`, with the pid that the start printed.
