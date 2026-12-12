---
name: agy
description: Delegate research, a second-opinion review or implementation to Google's Antigravity CLI (agy, Gemini 4 Neon) while Claude stays the lead. Use for web and repository research, a review from a model outside the Claude family, a scoped code change, continuing an agy run, or any task the user says to hand to agy or Gemini.
---

# agy as the worker

Claude is the **lead**: it owns the brief, every decision, the review and the commit. agy executes. An agy report is a claim; the lead's review turns it into a fact.

## 1. Write the brief

Write it as [BRIEFS.md](../codex/BRIEFS.md) describes, with the contract of its kind: research, review or implementation. The implementation brief says "do not commit": the guard below blocks `git commit`, and the lead commits. One of its working rules carries agy's own limit:

- **One turn:** print mode ends with agy's first final message. Work handed to a subagent or a background command can miss the report: a backgrounded `sleep` left agy idle until the time limit ended the run.

## 2. Run it

From the worktree the work belongs to, with `<skill dir>` the folder of this file:

```bash
node <skill dir>/agy-agent.mjs --cwd . --out .scratch/<task> --model gemini-4-neon-high --time 40m \
  --prompt "Read <pstack>/skills/poteto-mode/worker.md before anything else.
Read <absolute path to BRIEF.md> and carry it out."
```

The runner starts agy with `guard.json`, stream events and the time limit, with stdin closed. It writes the events of each attempt to `events.jsonl` in `--out`, agy's stderr to `agy-log.txt` and the final response to `report.md`, and prints a summary as its last line (step 3). Run it in the background: `run_in_background` in Bash, or `.timeout(3000)` on the REPL `$` call; the harness notifies on exit. Shell wrapper text that names `git` makes a worktree-isolated session refuse the launch: keep the command as written, with the brief in its file.

- **Workspace:** agy works in `--cwd` and loads that directory's `AGENTS.md`. Add `--add-dir <dir>` for each other directory it must write.
- **Model:** Gemini 4 Neon, `gemini-4-neon-<low|medium|high|xhigh>`. `high` suits most work, `xhigh` a hard review or design, `medium` a lookup. Use the model the user names.
- **Time limit:** `--time` bounds the whole run, continues included. Use the brief's time limit; without one, take 20–40 minutes for research and review, and up to 60 for implementation.
- **Approvals:** a tool call that needs an approval ends a headless attempt with an empty report. The guard removes the known cases: it allows a read of `.git` and refuses a read of `.env` and `.env.local`, a refusal that the model sees and works around. The runner continues each other case in the same conversation, two times at most, and names the denied step. A read anywhere on the disk needs no approval, apart from agy's protected names at the workspace root (`.git`, `.env`, `config.json`, `hooks.json`, `mcp_config.json`); a write outside the workspace needs `--add-dir`.
- **Permissions:** run in agy's default mode. Its commands start in a terminal sandbox (no network, no `pnpm`, no git data outside the worktree), and agy's own reviewer decides, command by command, whether one may run outside it. In the trials it let out `pnpm` tests, `git` in a `wt` worktree, `gh` and network calls, and refused one `gh release view`; a refused command returns `permission check failed for unsandboxed …` to agy, and the run goes on. The deny rules of `guard.json` match a command's plain prefix only (`git -C . commit` and `sh -c '…'` pass), so they catch slips; the brief and the lead's diff review stay the control. The auto-mode classifier denies `--dangerously-skip-permissions`, and `--mode auto` falls back to the default mode on this account.
- **Untrusted content** (a stranger's pull request): add `--sandbox`. In the trials it blocked `pnpm`, `curl`, writes outside the workspace and `read_url_content`, and `gh` failed on its unreadable config in one of two runs. It narrows what injected text can do, and suits a read-only review only.
- **Waiting:** end the turn or do other work until the exit notice arrives, then read the result.
- **Progress:** when the user asks how the run goes, arm `Monitor` on `tail -n +1 -F .scratch/<task>/events.jsonl | jq --unbuffered -r -f <skill dir>/progress.jq`: one line per finished tool call (`DONE` or `ERROR`), then the outcome.

## 3. Read the result

The summary is one JSON object: `outcome`, `cause` (why the run ended other than with a report, when the runner knows it), `report` (the path of `report.md`), `conversation`, `denied` (each denied step as `tool` and `path`), `attempts`, `changed` (the tracked files of `--cwd` that the run changed) and `log`. Compare `changed` with the brief: a read-only brief leaves it empty.

| Exit | `outcome` | Meaning | Next |
| --- | --- | --- | --- |
| 0 | `report` | The run ended with its report | Accept it (step 5) |
| 3 | `denied` | The last attempt ended at a denied step with no continue left: three attempts, under 60 s of `--time` left, or no conversation id (`attempts` and `denied` tell which) | Take each step in `denied` yourself, or rerun with `--add-dir` for a write outside the workspace |
| 4 | `timeout` | The time limit ended the run; `report` names the partial response when there is one | Read `git status`, then ask the user before more quota goes to it: continue with the remaining work and a new limit, or stop |
| 5 | `quota` | The agy quota ran out | Tell the user the reset time that `agy-log.txt` names; continue after it |
| 1 | `error` | agy failed, the runner could not prepare the run (`--cwd`, the brief, `--out`), or a signal stopped it | Read `cause`; without one, `agy-log.txt`: an unknown model lists the valid ids |
| 6 | `unavailable` | agy did not start; `cause` holds the system's message (`spawn agy ENOENT`: agy is not on `PATH`) | Run the panel without the agy seat, or install agy |

## A quick question

For one factual question with no repository work, such as a second opinion on a claim, skip the brief and wait in the foreground:

```bash
agy -p "<question>" --model gemini-4-neon-low --output-format json --print-timeout 2m < /dev/null | jq -r .response
```

Treat the answer as a claim to check, as with any report.

## 4. Continue a run

The `conversation` of the summary continues the run with its context: a fix batch, a changed brief, a denied step.

```bash
node <skill dir>/agy-agent.mjs --cwd . --out .scratch/<task> --model gemini-4-neon-high --time 40m \
  --conversation <conversation> --brief <absolute path to FOLLOWUP.md>
```

The follow-up brief holds the findings to fix or the changed requirement; the conversation knows the rest. A running agy takes no messages: to change its course, stop the runner, then continue with the new brief and a line to re-read the worktree's `git diff`.

## 5. Accept the result

Follow [BRIEFS.md → Accept the result](../codex/BRIEFS.md#accept-the-result).

## Rules

| Rule | What enforces it |
| --- | --- |
| A read of `.git` at the workspace root goes on | `permissions.allow` in `guard.json` |
| A read of `.env` or `.env.local` at the workspace root is refused, and the run goes on | `permissions.deny` in `guard.json` |
| Every run has `guard.json`, stream events, a time limit and a closed stdin | `agy-agent.mjs` |
| An attempt that ends at a denied step continues in its conversation, two times at most, inside the time limit | `agy-agent.mjs`, tested by `agy-agent.test.mjs` |
| The summary is the last stdout line of every run past the usage check, and names the outcome, its cause, each denied step and the tracked files that the run changed | `agy-agent.mjs`, tested by `agy-agent.test.mjs` |
