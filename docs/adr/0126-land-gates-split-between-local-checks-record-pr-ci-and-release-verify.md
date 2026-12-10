# Land gates split between local checks, record PR CI, and release verify

Quality checks split by cost and environment across local checks (`pnpm verify`), pull-request CI (`mise run lint` and `mise run test`), and the release gate (`pnpm verify --release`).

## Considered Options

- **Pre-push hook running full `pnpm verify` with zero PR CI**: we ran every check locally before push and ran no checks on pull requests. We dropped that split in spec #122 (#129) because running affected package tests in pull-request CI tests the merged tree on Linux while keeping local checks fast.
- **Checks only on release PRs**: failed to gate feature lands on the merged tree and blocked single-command release automation.
- **Release triggered by a tag push**: prevented the source repository's release tag from acting as the idempotent completion gate of a publish.

## Consequences

- A failed `release.yml` `verify` job leaves a version commit on `next` or `stable` with no release; recovery is to merge the fix and re-run `release.yml` via `workflow_dispatch`, where the tag gate publishes only missing products.
- Timing-sensitive worker-responsiveness limits stay out of the land and release gates: the End-to-end Run reports the timings, and `pnpm e2e:performance` on the reference machine enforces the limits ([ADR 0116](0116-e2e-timing-limits-use-a-reference-machine.md)).
