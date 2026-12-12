# The shared base of the Obsidian plugin is three layered packages

ZotLit on desktop, ZotLit on mobile and ZotLit Reader are thin hosts over one code base, and a mobile host has no Node and no Electron. The shared base is therefore three packages, divided by what the host provides, and each imports only the layers below it: `@zotlit/plugin-kernel` uses no host API, `@zotlit/obsidian-kit` uses the `obsidian` API and loads on Obsidian Mobile, and `@zotlit/obsidian-desktop` needs Node or Electron. The generated Messages are a package of their own, `@zotlit/plugin-messages`.

## Considered Options

- **One package for the kernel and the Obsidian layer**: a Worker that uses the host-free code would load the `obsidian` module, and lint could not hold the host-free boundary.
- **The Messages inside the kit**: the kernel reads messages too, and it is below the kit.
- **Desktop code in the app**: ZotLit Reader needs the shared files without the app.

## Consequences

- A file that one unit uses lives in that unit.
- A file that reads a service moves to the unit that owns the concept, or is split so that only the shared part moves down.
- A file whose top level reads an Obsidian global belongs in the kit, not in the kernel or another host-free layer, even when it imports no `obsidian` module. Lint (`zotlit-obsidian/no-obsidian-global-at-load`) reports such a read.
- The rules of one helper, and the Obsidian and Zotero behavior behind them, are comments at that helper. The private Obsidian interfaces are in [`obsidian-ex.d.ts`](../../packages/obsidian-kit/src/typings/obsidian-ex.d.ts).
