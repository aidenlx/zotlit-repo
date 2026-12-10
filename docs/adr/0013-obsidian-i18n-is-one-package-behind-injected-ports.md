# Obsidian i18n is one package with host-owned lifecycle

The JSON Language Pack compiler, schema, validation, interpreter, CLI, Vite
integration, and lifecycle vocabulary — locale resolution (`resolveLocale`),
the Situation union, and the Pack Source and Locale Catalog types — live
together in `@zotlit/obsidian-i18n`. The compiler emits an isolated runtime
for each consumer project, with a `StructuredLogger` port (`setLogger`). The
Language Pack Lifecycle itself (consent, device cache, download, and UI) lives
in each host ([#1710](https://github.com/aidenlx/zotlit/issues/1710)): ZotLit
runs it as its `LanguagePack` Effect service, reading storage, language, and
HTTP from the plugin's own capabilities. A host's lifecycle is short and
follows its own runtime and UI, while the security-sensitive pack contract and
validation stay versioned as one unit in the package without coupling it to
ZotLit or package-global locale state.

## Considered Options

- **Keep the headless lifecycle inside `@zotlit/obsidian-i18n` behind injected
  ports** — originally built and later dropped
  ([#1710](https://github.com/aidenlx/zotlit/issues/1710)): a host's lifecycle
  is short and follows its own runtime and UI; the security-sensitive part,
  pack validation, stays in the package.
- **Split compiler, runtime, and lifecycle packages** — introduces coordinated
  versioning around one pack schema without an independent consumer for any
  part.
- **Import Obsidian and render notices/settings inside the package** — couples
  reusable pack validation and tooling to one UI and copy surface.

## Consequences

- The browser-safe runtime and lifecycle vocabulary are exported separately
  from Node-only compiler and Vite entry points.
- Generated runtimes own active-pack state independently.
- The workspace package remains private until publication is intentionally
  scheduled, while its API is designed as a third-party contract.
- Logging goes through an injected `StructuredLogger` port with a no-op
  default rather than LogTape, so a consuming plugin is free to pick its own
  logging stack. ZotLit gives the generated message runtime a logger that
  writes through `Effect.log*` under the `i18n` category.
- The compiler emits the Locale Catalog (base locale plus remote pack
  filenames); the consumer supplies the Pack Source (base URL and origin) and
  Locale Aliases, and composes pack URLs. Release policy stays with the
  consumer while facts the compiler already produces are never restated by
  hand.
- The package stays free of any `obsidian` dependency: each host reads
  Obsidian's language and device storage itself.

The plugin locale resolver maps Obsidian's `zh` code to the `zh-CN` catalog. Creator summaries join two names with the list pattern of the locale in which messages are rendering. Use the native list formatter for the pair so the summary does not insert bidi isolate characters.

## Obsidian startup, consent, and installation

Set the message runtime's locale and apply a validated cached pack before
the service graph builds because early notices already use the message
facade. A storage read failure propagates from startup. Resource Releases supply
the pack for the running plugin version, so its Messages match that build.

Respect stored consent across starts. An accepted locale without a cached
pack starts a background refresh. A decline dismisses the offer and leaves
Settings available for later installation. Give one download
the layer's Scope and let callers join it.
A reset interrupts the download and its waiters. The active pack stays
applied until restart. A pack cached this session but never applied loses
its pending restart when cleared. Reset Language Packs deletes every key
under `<namespace>:i18n:pack:` and `<namespace>:i18n:consent:` in the vault's
device storage, so it removes the packs and consents of each plugin version,
not only of the running build; a reset and a downgrade then offer the pack
again in both builds, while the other plugin's keys and the language
preference stay. `DeviceStorage` lists the keys of this vault: because
Obsidian documents only `App#loadLocalStorage` and `App#saveLocalStorage`,
`appDeviceStorageSource` lists the `window.localStorage` keys under Obsidian's
`${appId}-` prefix, beside the load and save calls whose keys it mirrors (a
desktop check in Obsidian 1.15.1 confirmed the prefix and that a reset keeps
the keys of other vaults). Rejected: reading the prefix through the documented
API, which needs a probe write on each listing. Accepted limits: the listing
depends on Obsidian's undocumented `${appId}-` key prefix (recheck `app.js`
after an Obsidian update); a reset in an older build removes only that build's
pack; and startup leaves packs cached by earlier versions in localStorage
until the next reset. [Issue 178](https://github.com/aidenlx/zotlit-repo/issues/178) · [PR 240](https://github.com/aidenlx/zotlit-repo/pull/240) (`f12822019`)
