# The publish repository is a thin generated shell over a bundle package

The source lives in `aidenlx/zotlit-repo`, and `aidenlx/zotlit` keeps what users reach: the plugin, Resource and Companion releases, the Obsidian community directory entry, the old issues and the discussions. Installed Companions read their `update_url` from `aidenlx/zotlit`, so that repository cannot move. The directory builds and reviews a plugin from the repository that its entry names, so the release `main.js` must be the one that repository builds, and a plain build of the source and a rebuild of a published package cannot give the same bytes. Each production build therefore writes a bundle package (one unminified ES module that inlines every workspace and third-party module, with only the modules that Obsidian provides left as imports) and a generated shell for the publish repository, whose build turns that package into the release `main.js`. `pnpm release:check-shell` builds the shell and compares its `main.js` and `styles.css` with the app's build byte for byte.

## Considered Options

- **Third-party packages as dependencies of the bundle package**: an external `effect` resolves before the `effectEntry` plugin sends plugin code to the kernel's wrappers, an external rule runs before the Preact aliases, inlined and external packages would load two copies of Effect, and a registry install resolves transitive versions again, so the released `main.js` could hold code that the End-to-end Run never ran.
- **Commit a built `main.js` to the publish repository**: the directory builds from source and compares.
- **A shell that holds the host source**: kept as the fallback if the directory reviews a thin shell badly.

## Consequences

- The release `main.js` is proved by the byte comparison, not by an End-to-end Run of the shell's build.
- The plugin release workflow starts only on a tag that begins with a digit, so `res-`, `zt-` and `reader-` tags do not start it. A beta publishes with `--prerelease --latest=false`. The workflow downloads each resource anonymously and compares its bytes with the packaged resource before it publishes the release.
- The shell exempts the bundle package from the minimum release age, because the shell builds just after the package is published.
