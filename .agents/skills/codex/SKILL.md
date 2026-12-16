---
name: codex
description: Delegate research, a code review or implementation to the Codex CLI (GPT) while Claude stays the lead. Use for a source-backed investigation, a review through Codex, classifying or auditing many files, mass edits, executing a written plan, continuing or handing off a Codex run, or any task the user says to hand to Codex.
---

# Codex as the worker

Claude is the **lead**: it owns the brief, every keep or delete call, the review and the commit. Codex executes. A Codex report is a claim; the lead's review turns it into a fact.

## 1. Write the brief

Write it as [BRIEFS.md](BRIEFS.md) describes, with the contract of its kind: research, review or implementation. For an audit or a classification, the research contract applies and the brief says "change no files".

## 2. Run it

```bash
codex exec -c model_reasoning_effort='"high"' --approve-for-me \
  -C <worktree> --add-dir <main checkout>/.git \
  --color never -o .scratch/<task>/codex-last.md \
  "Read <pstack>/skills/poteto-mode/worker.md before anything else.
Read <absolute path to BRIEF.md> and carry it out." < /dev/null > .scratch/<task>/log.txt 2>&1
```

Run it in the background: `run_in_background` in Bash, or `.timeout(3000)` on the REPL `$` call; the harness notifies on exit. The log header names the `model`, `provider`, `sandbox` and `session id`: read it once the run starts.

- **Model and effort:** the config's `model` runs by default. Pass `-m <model>` when the user names one; `~/.codex/models_cache.json` lists the models and their effort levels. Effort: `high` for Sol (`gpt-*-sol`), `medium` for Astra (`gpt-*-astra`). Astra digs low-level, runs load tests and tunes peak performance; the Claude lead (Opus or Fable) sets direction, finds root causes and summarizes Astra's long reports.
- **Provider:** read the `provider:` line of the log; a `custom` block in `~/.codex/config.toml` can sit unselected. The file holds an API key: print only the lines you need. On DeepSeek (`provider: custom`, `base_url` at `api.deepseek.com`), pass `-m deepseek-flash`; read-only audits ran clean there, and edits and `review` are untried, so probe with a read-only brief first.
- **Session:** the run keeps its session for a second turn: a fix batch, a changed brief, a handoff. Add `--ephemeral` to a one-shot whose report is the whole product (an audit, a classification, a review).
- **Approvals:** `--approve-for-me` routes Codex's approval requests through its automatic reviewer in the `workspace-write` sandbox. The `sandbox:` line of the log says whether the sandbox has network access, which web research needs. Use the flag alone, without `-s`: the auto-mode classifier denies `approval_policy="never"` as an unsafe agent.
- **Fast mode:** the config's `service_tier` sets it; `~/.codex/models_cache.json` lists each model's tiers under `service_tiers`. Pass `-c service_tier='"<tier>"'` when the user asks to change it.
- **Prompt:** always the two lines of [BRIEFS.md](BRIEFS.md) that point at `worker.md` and the brief. Prompt text that quotes a `git` command makes a worktree-isolated session refuse the launch.
- **Writable dirs:** a `wt` worktree keeps its git data in the main checkout. For a run that commits, `--add-dir` that checkout's `.git` (`git rev-parse --git-common-dir`); leave it out when the brief says "do not commit". Add any cache outside the worktree that the build writes to.
- **Slices:** for a many-file audit or cleanup, split by directory into slices of similar size, one `codex exec` per slice, each writing its own report and a ledger (`path | action | reason | retained cover`). Slices that edit one worktree share no files.
- **Memory:** each run starts its own test and build processes, and memory pressure makes the harness kill background runs. Start with two parallel runs, and tell each to run one heavy check at a time.
- **Tests in the sandbox:** the repository's memory gate probes `sysctl`, which `workspace-write` denies, so Vitest's global setup fails with `MemoryGateIoError`. Add to the brief: run single-file Vitest with `ZOTLIT_MEMORY_GATE=off`. The lead runs the test files of the changed code outside the sandbox with the gate on. CI runs the package suite and its consumers. In the sandbox, `pnpm lint:files` prints Turbo `IO error: Operation not permitted` warnings and still runs. macOS has no `timeout` on `PATH`.
- **Desktop work** (e2e runs, the desktop lock, a running Obsidian or Zotero): `workspace-write` blocks `ps` and the app sockets. Run with `-p desktop`, which layers `~/.codex/desktop.config.toml` (`sandbox_mode = "danger-full-access"`) on the base config, and omit `--approve-for-me`, which forces `workspace-write`. Confirm `sandbox: danger-full-access` in the log header, allow desktop runs in the brief, and run one at a time. When the profile file is missing, ask the user to create it.
- **Report file:** `-o` overwrites its path, so keep it distinct from any report the brief asks Codex to write.

To watch the run and send it messages while it works, use the runner in [STEER.md](STEER.md). For a run that lasts hours, loops toward a target or measures on a shared device, follow [LONG-RUN.md](LONG-RUN.md).

## 3. Continue a run

`resume` continues a kept session with its context: a fix batch, a changed brief, a handoff. The `session id:` line of the first run's log header names the session.

```bash
codex exec -c model_reasoning_effort='"high"' --approve-for-me \
  -C <worktree> --add-dir <main checkout>/.git \
  --color never -o .scratch/<task>/followup-last.md \
  resume <session id> "Read <absolute path to FOLLOWUP.md> and carry it out exactly." < /dev/null > .scratch/<task>/followup-log.txt 2>&1
```

- **Options:** `-C`, `--add-dir` and `--approve-for-me` belong to `codex exec` and go before `resume`; `-m`, `-c` and `-o` work on either side. Repeat the options of the first run.
- **Follow-up brief:** a file holding the findings to fix or the changed requirement. The session knows the rest.
- **Changing a running brief:** stop the run, edit the brief, and resume with a line that tells Codex to re-read the brief and its uncommitted edits (`git diff`).
- **Handoff:** stop the process and resume with a brief that asks for `.scratch/<task>/HANDOFF.md`: each criterion's state with its evidence, the design so far, open questions, the last result of every check, the remaining steps in order, and "change no other file".
- **Lost session** (`--ephemeral`, or an id never read): start fresh with a brief that tells Codex to read `log.txt` and the worktree's `git diff`.

## Code review

Run a review as step 2 with the review contract of [BRIEFS.md](BRIEFS.md#review), `--ephemeral`, and no `--add-dir`.

Codex's own review mode, `codex exec review`, reviews a git scope with Codex's built-in instructions and needs no brief.
```bash
codex exec -C <worktree> review -m <model> -c model_reasoning_effort='"medium"' --ephemeral --commit <sha> \
  -o .scratch/<task>/review-<sha>.md < /dev/null > .scratch/<task>/review-<sha>-log.txt 2>&1
```

- **Options:** `-C` goes before `review`; after it, the run exits `2` with a usage message and no report. A prompt argument replaces the built-in instructions and cannot go with a scope flag.
- **Approvals:** `review` has no `--approve-for-me`; it reads the approval and sandbox settings of `~/.codex/config.toml` (`auto_review`, `on-request`, `workspace-write`). Pass `-c` overrides where they differ.
- **Several changes in one range:** run one `--commit` review for each change, four at a time. Each takes about a minute with Astra at `medium`. A commit review does not see the later commits, so check each finding against the tip.

## 4. Accept the result

Follow [BRIEFS.md → Accept the result](BRIEFS.md#accept-the-result). Give each review finding its outcome and severity, a `[P1]`–`[P3]` comment by its proof.
