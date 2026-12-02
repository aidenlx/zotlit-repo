# Land gates split between local checks, record PR CI, and release verify

Quality checks split by cost and environment across `pnpm verify --local`, record pull-request CI (`pnpm verify --pr`), and the release gate (`pnpm verify --release`).

```text
task branch ──▶ pnpm land (Land Turn)
                  ├─ local:     pnpm verify --local   (format, generated artifacts, lint, typecheck, snapshot size)
                  ├─ record PR: .github/workflows/record-pr.yml → pnpm verify --pr (affected package tests + bundle budget)
                  └─ landing App fast-forwards main once CI passes

pnpm release ──▶ pnpm verify --release (all packages + pnpm review + desktop e2e) ──▶ main version commit
                                                                                        │
                                              release.yml: plan ──▶ verify (no desktop) ──▶ publish
```

## Decision

- **Local land gate (`pnpm verify --local`).** Runs inside the Land Turn on the rebased tree: formatting, generated contract artifacts and template data page, lint, typecheck, and snapshot size.
- **Record pull-request CI (`pnpm verify --pr`).** Each land opens a record pull request ([ADR 0102](0102-each-land-opens-a-record-pull-request.md)) whose workflow (`.github/workflows/record-pr.yml`) runs affected package tests and the bundle budget on Linux. The land holds its Land Turn until that check passes, then dispatches `.github/workflows/land.yml`, whose landing App fast-forwards `main`.
- **Full local check (`pnpm verify`).** Without a flag, scopes tests and the `@zotlit/e2e` typecheck with Turbo `--affected` against `origin/main` so contributors and agents can run the combined check locally.
- **Release gate (`pnpm verify --release`).** Checks every package and adds `pnpm review` (the Obsidian guideline ESLint backstop of [ADR 0020](0020-obsidian-guideline-review-runs-on-eslint-at-release.md)). Locally it also runs the full End-to-end Run and the start-up check (`pnpm --filter @zotlit/e2e measure:startup --check`); `release.yml` runs `pnpm verify --release` on the merged tree (skipping desktop checks) before publishing.

## Considered Options

- **Pre-push hook running full `pnpm verify` with zero PR CI**: we ran every check locally before push and ran no checks on pull requests. We dropped that split in spec #122 (#129) because moving the gate into `pnpm land` and offloading affected package tests and bundle budgets to `.github/workflows/record-pr.yml` tests the rebased tree on Linux while keeping local land turns fast.
- **Checks only on release PRs**: failed to gate feature lands on the merged tree and blocked single-command release automation.
- **Release triggered by a tag push**: prevented the source repository's release tag from acting as the idempotent completion gate of a publish.

## Consequences

- A failed `release.yml` `verify` job leaves a version commit on `main` with no release; recovery is to land the fix and re-run `release.yml` via `workflow_dispatch`, where the tag gate publishes only missing products.
- Timing-sensitive worker-responsiveness limits stay out of the land and release gates: the End-to-end Run reports the timings, and `pnpm e2e:performance` on the reference machine enforces the limits ([ADR 0116](0116-e2e-timing-limits-use-a-reference-machine.md)).
