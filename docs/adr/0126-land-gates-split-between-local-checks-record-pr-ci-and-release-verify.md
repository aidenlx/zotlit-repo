# Land gates split between local checks, record PR CI, and release verify

Quality checks split by cost and environment across local checks (`pnpm verify`), pull-request CI (`mise run lint` and `mise run test`), and the release gate (`pnpm verify --release`).

## Decision

- **Lint gate (`pnpm verify --local`).** Runs in pull-request CI as `mise run lint`: formatting, generated contract artifacts and template data page, lint (oxlint type-checks every file), and snapshot size.
- **Pull-request CI (`pnpm verify --tests`).** `.github/workflows/ci.yml` runs `mise run test`: affected package tests and the bundle budget on Linux.
- **Full local check (`pnpm verify`).** Without a flag, scopes tests with Turbo `--affected` against `origin/next` so contributors and agents can run the combined check locally.
- **Release gate (`pnpm verify --release`).** Checks every package and adds `pnpm review` (the Obsidian guideline ESLint backstop of [ADR 0020](0020-obsidian-guideline-review-runs-on-eslint-at-release.md)). Locally it also runs the full End-to-end Run; `release.yml` runs `pnpm verify --release` on the merged tree (skipping desktop checks) before publishing.

## Considered Options

- **Pre-push hook running full `pnpm verify` with zero PR CI**: we ran every check locally before push and ran no checks on pull requests. We dropped that split in spec #122 (#129) because moving the gate into `pnpm land` and offloading affected package tests and bundle budgets to `.github/workflows/record-pr.yml` tests the rebased tree on Linux while keeping local land turns fast.
- **Checks only on release PRs**: failed to gate feature lands on the merged tree and blocked single-command release automation.
- **Release triggered by a tag push**: prevented the source repository's release tag from acting as the idempotent completion gate of a publish.

## Consequences

- A failed `release.yml` `verify` job leaves a version commit on `next` or `stable` with no release; recovery is to merge the fix and re-run `release.yml` via `workflow_dispatch`, where the tag gate publishes only missing products.
- Timing-sensitive worker-responsiveness limits stay out of the land and release gates: the End-to-end Run reports the timings, and `pnpm e2e:performance` on the reference machine enforces the limits ([ADR 0116](0116-e2e-timing-limits-use-a-reference-machine.md)).
