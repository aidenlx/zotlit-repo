---
name: obsidian-asar-extract
description: |
  Extract and format Obsidian's runtime source (app.js and siblings) from an Obsidian
  `.asar` archive into `node_modules/.ob-rev-<version>/` so it can be grepped and read for
  reverse engineering. Use this whenever you need to inspect Obsidian internals, look up a
  minified export, hook an undocumented API, read Obsidian's own `app.css` stylesheet
  (a theme variable's value, such as `--text-faint`, for a contrast check) — anytime the analysis needs a readable
  `app.js` or `app.css` and it isn't extracted yet.
---

# Extract Obsidian source for reverse engineering

Obsidian ships its runtime as a minified `app.js` inside an `.asar` archive. The script
extracts it into `node_modules/.ob-rev-<version>/` and formats the top-level bundles, so line
numbers and `rg` are meaningful; `app.css` is Obsidian's full stylesheet.

## Resolve a version, reuse if already extracted

First settle on a **target version** `V`. If the user names one, use it. Otherwise default to
the version the plugin is built against — see "Default version" below. Then walk this order;
stop at the first hit:

1. **Reuse exact** — `node_modules/.ob-rev-<V>/app.js` exists → use it directly.
2. **Reuse near** — newest `node_modules/.ob-rev-<V.major>.<V.minor>.*/` exists → use it, and
   note the patch substitution (e.g. "analyzing 1.13.2 for target 1.13.1").
3. **Extract a named installed asar** — newest `obsidian-<V.major>.<V.minor>.*.asar` in the
   per-user dir (version is free from the filename) → extract it.
4. **Probe + extract the bundled archive** — read the bundled `obsidian.asar`'s version with
   `probe-version.mjs`; if it shares `V`'s `major.minor`, extract it.
5. **GitHub** — exact `vV` release exists → download `.asar.gz`, extract.
6. **Stop and ask** — nothing matches `V`'s `major.minor` (insider build, offline) → report `V`
   and the versions you found, and ask for an `--asar` path.

Never substitute across a **minor** boundary: a `1.12.x` archive is not a stand-in for a
`1.13.x` target. Reuse is the common case across repeated RE sessions, so always check the
`.ob-rev-*` directories before touching an archive.

### Default version

When no version is named, the target is the Obsidian API the plugin actually compiles against:

- **Primary** — the `obsidian` package version *as resolved from the plugin app workspace*
  (`<app>` below; the root guide → Repo shape names it; it declares
  `"obsidian"` as a dependency; follow that resolution rather than hardcoding a path):
  ```bash
  node -e "import('node:module').then(({createRequire})=>console.log(createRequire('$PWD/<app>/')('obsidian/package.json').version))"
  ```
- **Fallback** — if that can't resolve, `<app>/package.json` → `obsidian.minAppVersion`.

`minAppVersion` is only a compatibility floor, so it is the fallback, not the default: you want
the `app.js` whose export tables line up with the `obsidian.d.ts` you cross-reference.

### Probe an archive's version

`obsidian-<version>.asar` filenames carry the version, but the bundled `obsidian.asar` does not.
Read it without extracting:

```bash
node .agents/skills/obsidian-asar-extract/probe-version.mjs --asar <path-to-archive>   # prints e.g. 1.12.7
```

Peek into an archive only with these scripts: the `asar extract-file` CLI writes the file into
the current directory and clobbers a same-named file.

## Run it

```bash
node .agents/skills/obsidian-asar-extract/extract.mjs --asar <path-to-archive> [--out <directory>] [--force]
```

The script does not search your disk. Run it with no `--asar` to print where each OS keeps the
runtime archives and how to download a version from GitHub releases.

## After extraction

Analyze `node_modules/.ob-rev-<version>/app.js` with `rg` and targeted `Read` (it is large —
~160k lines for 1.15.1). The minified export tables (`PublicName: () => minifiedVar`) live in `app.js`
itself and are the source for name mappings.

Minified variable names drift between Obsidian versions: derive each mapping again from the
`app.js` of the version you extracted.
