# An agent starts the nightly runs, and a failure opens no issue

An agent on the maintainer's Mac starts the Nightly Test Run (`nightly-tests.yml`) and the Nightly End-to-end Run (`nightly-e2e.yml`) with `gh workflow run <workflow> --ref next`. The agent reads the result of each run and corrects each failure. The workflows have no `schedule` trigger, and a failed job opens no issue. This decision replaces ADR 0113, which Git keeps.

The schedule of GitHub Actions was not reliable. From 2026-11-23 to 2026-12-13, 29 of the 31 scheduled runs of the two workflows started 5 to 15 hours after their cron time, and the median delay was 7.7 hours. Each of the 8 scheduled runs on `next` started 12 to 15 hours late. No scheduled run started after 2026-12-13 08:31 UTC: the cron times of 2026-12-13 and 2026-12-14 passed with no run. The delays come from `gh run list --workflow <workflow> --json event,createdAt`, against the cron time that the workflow had on that day.

Each job still runs only for `refs/heads/next`, so a run on another ref skips each job. Notify Grok Bot (`nightly-e2e-notify.yml`) still posts each completed Nightly End-to-end Run on `next`, also when a dispatch started it. `pnpm release` still names the last run of each nightly workflow on `next` in the Release PR, whatever event started the run.

When an e2e or native job of the Nightly End-to-end Run or a test job of the Nightly Test Run fails, the action `.github/actions/evidence-link` uploads its evidence folder as one archive to the private R2 bucket `zotlit-nightly-evidence`, under `zotlit-repo/<run id>/<job name>/`, and prints a download link to the job log. GitHub serves an artifact from storage hosts whose names vary, so an agent in a cloud session with a list of allowed hosts cannot rely on them; the link needs one host, the S3 endpoint of the account. The link expires after 7 days, and the bucket deletes the archive after 30 days. Each person who can read the log can use the link. The evidence of the Nightly Test Run is the console output of its checks, and that run keeps no artifact.

## Considered options

- **A `schedule` trigger** (`nightly-tests.yml` at 19:37 UTC, `nightly-e2e.yml` at 20:11 UTC): we used it, and dropped it because of the delays and the missed runs above.
- **One open issue for each failed case** (ADR 0113): the step "Report failures" of each job opened an issue with `needs-triage` and `test-failure`, or added its evidence to the open issue of the same case. From 2026-11-30 to 2026-12-15 it opened 74 issues. We dropped it because the agent that starts a run reads the result of that run.
