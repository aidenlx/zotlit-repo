# Vite waits for Paraglide before dependency discovery

Framework plugins can discover dependencies during Vite configuration.
Waiting until `buildStart` to generate imports lets the framework see missing
files on a fresh checkout.

`packages/scripts/lib/paraglide-vite.ts` awaits Paraglide compilation in Vite's
configuration hook before Vite creates environments and scans dependencies.
Vite owns filesystem watching. The compiler and the incremental cache stay
local to the Vite plugin instance. To reuse files already on disk, the plugin
seeds hashes from each file's contents and absolute destination, which are
the inputs used by the compiler's writer.

A change can arrive while the compiler is writing. Queue rebuilds so they
finish in order and only one compiler writes to the output at a time. A dev
watch failure reports a warning so the next edit can retry compilation.

[Paraglide's upstream bundler integration](https://github.com/opral/paraglide-js/blob/abeba5009e22761518964dcfc1ec8f49d4551f41/src/bundler-plugins/unplugin.ts)
