# @zotlit/paraglide-vite

## Compilation lifecycle

Await initial compilation in Vite configuration: framework plugins can resolve generated imports before `buildStart`. Keep compiler output hashes and input tracking local to each plugin instance. Vite owns filesystem watching and hot updates.

The root `project.inlang/settings.json` loads the message format plugin from this package's installed `@inlang/plugin-message-format`, so keep that package in `dependencies`.
[src/index.test.ts](src/index.test.ts) exercises real Vite startup and filesystem watching. On macOS, run with filesystem watcher access; sandboxed watchers can start successfully and deliver no events.
