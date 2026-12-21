# Obsidian guideline review runs on ESLint at release

Obsidian publishes its plugin developer guidelines as `eslint-plugin-obsidianmd`
and runs a broader community-directory scanner on submission. The type-free
`obsidianmd/*` rules run in oxlint on every lint through
`packages/config/oxlint-plugin-obsidian.ts`, because oxlint + oxfmt are the
routine toolchain. The six type-aware `obsidianmd/*` rules — including checks
like "this API needs a newer `minAppVersion`" — stay in ESLint because oxlint
gives a JS plugin no type information, and `packages/scripts/lib/review-eslint.config.js` mirrors the
community directory scanner's full config so `pnpm review` reports every
error-level finding the scanner would raise. ESLint runs at release rather than
on every edit.

Release-scoped is a deliberate scope for the ESLint pass, not a performance
concession. These rules move with Obsidian's review process rather than with our
code, so a violation appears when _they_ change, not when _we_ commit — which
makes per-PR ESLint runs mostly noise, and makes the moment before submission
the moment that matters. `release-check.yml` runs `pnpm review` on
the Release PR, and the `verify` job in `release.yml` runs `pnpm verify --release`
after merge and before anything publishes
([ADR 0126](0126-checks-split-between-pull-request-ci-local-verify-and-the-release-gate.md)).

Because the community directory scanner reports more than the `obsidianmd/*`
rules alone, `packages/scripts/lib/review-eslint.config.js` mirrors its inherited rule blocks and severity
translation (lowering non-`obsidianmd` scanner errors to advisory warnings while
keeping `eslint-comments/*` severities; see [Scanner config
synchronization](#scanner-config-synchronization)) rather than enabling the
plugin's `recommended` config verbatim, where 176 extra rules would re-litigate
oxlint's own tuning (`typeAware`/`typeCheck` is already enabled in oxlint).

The awkward part is TypeScript. typescript-eslint needs the classic JS compiler
API, and TypeScript 7 — the Go-native port the repo builds with — ships no API
at all; typescript-eslint checks `versionMajorMinor >= 7` and throws. Six of the
`obsidianmd` rules are type-aware, including `no-unsupported-api`, the most
valuable one, so dropping type information was not an option. The root
`package.json` therefore aliases `typescript` to `@typescript/typescript6`,
which is Microsoft's own documented recipe for exactly this case, while every
workspace package keeps `typescript` at 7 through the catalog. pnpm's isolated
`node_modules` is what makes the two coexist. **This is temporary**: Microsoft
has stated TypeScript 7.1 will ship a new API, and this alias should be deleted
once typescript-eslint supports it.

## Considered Options

- **Skip the scan; rely on Obsidian's submission review** — no second linter, no
  aliased TypeScript, and violations are found by a human reviewer after
  submission, when the fix costs a new release rather than a commit.
- **Run it on every PR alongside oxlint** — catches violations earliest, at the
  cost of a full ESLint + type-aware pass on every PR for rules that change on
  Obsidian's schedule, plus two linters reporting on the same diff.
- **Put the ESLint stack in `apps/obsidian`** — the obvious home, and impossible:
  that package needs real TypeScript 7 for its own `tsc --noEmit`, and one
  package cannot resolve `typescript` to both 6 and 7.
- **Isolate it in a `packages/plugin-review` workspace** — cleaner blast radius
  for the TS 6 alias, at a whole workspace package for one config file, and the
  run still needs the repo root as cwd because the plugin reads `manifest.json`
  from `process.cwd()`.
- **Drop the type-aware rules and skip the alias entirely** — removes the
  TypeScript problem and with it `no-unsupported-api`, `prefer-create-el`, and
  four other rules, leaving the cheapest half of the check.
- **Enable only the 39 `obsidianmd/*` rules in ESLint** — initially used to
  keep ESLint strictly separate from oxlint, then expanded to mirror the
  community directory scanner's full config (with non-`obsidianmd` scanner rules
  lowered to advisory warnings) because the directory scanner reports more than
  `obsidianmd/*` alone.
- **Keep the plugin's full `recommended` config verbatim** — maximum fidelity to
  upstream's intent, and 44 errors on the first run that had nothing to do with
  Obsidian's guidelines and everything to do with re-litigating oxlint's
  settings.
- **Separate `plugin-review.yml` workflow on `release/**` PRs** — originally
  used as the CI backstop; removed when release verification consolidated into
  the `verify` job in `release.yml` ([ADR 0126](0126-checks-split-between-pull-request-ci-local-verify-and-the-release-gate.md)).

## Shared review program

`pnpm review` uses one TypeScript program to cover the Obsidian app
and its bundled plugin packages with the app's compiler options.
Separate programs would each load the packages they import, and the
combined memory use exceeds the default Node heap. The
`lint:plugin-packages` task checks the review program's package list.

## Scanner config synchronization

Keep the rule blocks, severity translation, and ignore list aligned with the type-aware branch of `buildScannerEslintConfig` in `obsidianmd/obsidian-workflows`. The copy used `src/lint.ts` at revision `8167caed39664214d82c86fdfa32e06d8d55f61d`. The inherited scanner blocks lower other errors to advisory warnings and keep the `eslint-comments/*` severities. Use Oxlint directives for Obsidian rules because the scanner rejects their ESLint suppression. Starting from the scanner's broad recommended globs, allow traversal through each ancestor of the review roots.

Read the selected app's minimum version from its package metadata for the unsupported-API rule. The root store manifest reflects stable ZotLit releases only. Run the scanner from the repository root and declare a separate JSON-language block for the manifest because the inherited JSON block targets `package.json`.

The review checks the code that ships. It skips test support (`__fixtures__`, `*.browser-test.*`, `*.bench.*`) and the development-only replica benchmark, which `__DEV__` gates and the bundle gate (`developmentOnly` in `packages/scripts/lib/shell/plugins.ts`) keeps out of `main.js`.

The copied bibliography keeps an inline `font-variant` because clipboard HTML carries no stylesheet. The review turns `obsidianmd/no-static-styles-assignment` off for that file, as `packages/citations/oxlint.config.ts` does.

Validate the minimum Electron version separately. It belongs
to the package's Obsidian settings and is injected at build
time. The emitted plugin manifest follows Obsidian's schema.

[Manifest validation](../../packages/scripts/lib/obsidian-manifest.ts)

Both repository review configurations use the scanner's style ignore list from `src/lint.ts` at `8167caed39664214d82c86fdfa32e06d8d55f61d`. Validate the manifest derived from each published plugin's package metadata because the checked-in manifest can still describe the last stable release. Pass the derived manifest through ESLint's `manifest.json` input and use quiet mode to select the error-level validation rule.
