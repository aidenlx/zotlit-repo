# Vite waits for Paraglide before dependency discovery

Framework plugins can discover dependencies during Vite configuration.
Waiting until `buildStart` to generate imports lets the framework see missing
files on a fresh checkout.

`packages/paraglide-vite/src/index.ts` awaits Paraglide compilation in Vite's
configuration hook before Vite creates environments and scans dependencies.
Vite owns filesystem watching. The compiler and the incremental cache stay
local to the Vite plugin instance. To reuse files already on disk, the plugin
seeds hashes from each file's contents and absolute destination, which are
the inputs used by the compiler's writer.
