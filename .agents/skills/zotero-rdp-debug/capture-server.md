# Verify outbound HTTP notifications

When the plugin's job is to send something (the notify feature POSTs events to Obsidian),
inspecting internal state is insufficient — prove the bytes leave Zotero.

Run the capture server that [the Companion guide](../../../apps/zotero/AGENTS.md) → Commands
names, on the port of the plugin's notify URL pref (the guide names the file of its default):

```bash
node <capture-server.ts path> <port> > .scratch/capture.log 2>&1 &
until rg -q "listening" .scratch/capture.log; do sleep 1; done
```

Trigger the behaviour via `zotero-rdp.ts` and read `.scratch/capture.log`. Each `POST /notify` body
is logged with a timestamp — a line appearing is end-to-end proof the plugin dispatched; an
empty log means it did not (check prefs, enablement flags, and observer registration).

Stop the capture server when done:

```bash
pkill -f "capture-server.ts"
```
