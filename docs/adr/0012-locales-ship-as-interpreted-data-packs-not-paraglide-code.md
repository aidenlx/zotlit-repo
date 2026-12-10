# Locales ship as interpreted data packs, not Paraglide-emitted code

Community-plugin review forbids remote code and bundling every locale grows
`main.js` for all users, yet `project.inlang/` and the Inlang message format
must stay the authoring source of truth. We therefore replace Paraglide's
emitted runtime with a ZotLit-owned build-time compiler (reading the project
through `@inlang/sdk`) that emits typed message wrappers, a bundled English
pack, and one pure-data JSON Language Pack per other locale, executed by a
small eval-free interpreter in the plugin; non-English packs are downloaded
only on explicit user consent from the plugin release's parallel Resource
Release ([ADR 0019](0019-runtime-assets-ship-on-a-parallel-resource-release.md))
and applied after restart.

## Considered Options

- **Paraglide locale modules, fetched remotely** — still delivers executable
  JavaScript; fails the review constraint.
- **Bundle every locale** — the `feat/i18n` experiment branch does this with
  an ICU/`use-intl` runtime; rejected as the shipping design because bundle
  size scales with locale count and the authoring model would leave Inlang.
  That branch remains reference material for build integration only.
- **i18next / ICU runtime with dynamic JSON** — loads data fine but migrates
  the message format and authoring workflow.
- **Per-locale plugin builds** — avoids remote anything but multiplies
  distribution artifacts and loses runtime locale selection.

## Consequences

- The compiler and interpreter are owned code, maintained against their own
  contract tests.
- Translations update only with plugin releases, carried on each release's
  parallel Resource Release ([ADR 0019](0019-runtime-assets-ship-on-a-parallel-resource-release.md));
  there is no independent translation release channel and no version pointer —
  the pack cache is keyed by plugin version, so an update triggers one refetch
  per device.

## Compiling the Obsidian plugin's Language Packs

The site's, Companion's, and Reader's namespaces normally go to their own
hosts. The main plugin includes Workbench Messages, exposes those Messages as
a scoped object where the Workbench needs one, and includes the Companion
labels quoted by the live-updates descriptions. It bundles the Language Pack
lifecycle copy because it has to display that copy before a Language Pack
exists.

## Compiler and runtime contract

The base locale alone defines the wrapper's input contract. A translation
can omit a Message or use fewer inputs. Missing translations fall back
per Message. A translation using an undeclared input is dropped and
reported, and a Message absent from the base has no wrapper.

An Included Message overrides prefix selection. Its dotted ID can use a
safe local binding and a literal export name. The generator checks identifier
names, and the runtime imports must also have distinct bindings.
[Renderer binding follow-up](https://github.com/aidenlx/zotlit-repo/issues/69)

Packs use compact JSON
because they have a byte cap. The runtime rejects schema mismatches
and validates the message grammar within the pack limits. It
distinguishes a newer schema, which needs a plugin update, from an
artifact this build cannot read.

Cleanup should remove old artifacts that the compiler owns.
[Namespace cleanup follow-up](https://github.com/aidenlx/zotlit-repo/issues/70)

## Obsidian build checks

The runtime refuses packs above its size cap. When another host adds a group of messages, exclude that prefix from the Obsidian pack if Obsidian never reads it.

## Documentation links

Choose the docs edition from Obsidian's current language. Obsidian's `zh`
opens the `/zh-CN` edition even without an installed Language Pack.
Other languages open the English edition. Keep this host lookup out of the
shared constants imported by workers. [Documentation URL builder](../../packages/obsidian-kit/src/docs-url.ts)
