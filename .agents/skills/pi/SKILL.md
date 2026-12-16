---
name: pi
description: Delegate implementation to the pi CLI on DeepSeek Flash while Claude stays the lead. Use for a scoped code change, a mechanical migration, a fix of a located defect, a diagnosis by experiment, a check against a list, continuing a pi run, or any task the user says to hand to pi or DeepSeek.
---

# pi as the worker

Claude is the **lead**: it owns the brief, every decision, the review and the pull request. pi executes. A pi report is a claim; the lead's review turns it into a fact.

Keep with the lead, or with another worker, what pi was weak at in its first 34 runs: a design tradeoff, a security boundary, a guarantee in public text, and the final verdict on a change.

## 1. Write the brief

Write it as [BRIEFS.md](../codex/BRIEFS.md) describes, with the contract of its kind. pi proves what the brief names and little beside it, so state each requirement below as a numbered result where it applies. Each line is a defect that a pi run left behind its own green checks:

- **CI's own commands:** `pnpm lint` and the tests that CI runs, in place of the `lint:files` line of BRIEFS.md.
- **Each pass:** a cleanup such as `/deslop`, with its skill file by absolute path and "what it changed" in the report. Written as a working rule, it was skipped.
- **The real object:** the proof acts on the product's own field, window or file. A stand-in that pi made hid a password leak.
- **The effect:** a command reads back what it did before it exits 0, and one negative case shows it fail.
- **The long run:** what ends this after an hour: each lease, timeout and silence limit it crosses.
- **The other callers** of a shared rule that the change edits, and one home for each rule: pi copies a module and edits the copy.
- **Each input field** that a third-party tool passes on, and for each guarantee in a document, the code that enforces it.
- **One acceptance condition** per result. Given two, pi takes the easier one.
- **For a diagnosis:** a cause counts when the failure goes on and off with that one factor.

## 2. Run it

From the worktree the work belongs to, with `<skill dir>` the folder of this file:

```bash
node <skill dir>/pi-agent.mjs --cwd . --out .scratch/<task> --time 2h --brief <absolute path to BRIEF.md>
```

Run it in the background: `run_in_background` in Bash, or `.timeout(3000)` on the REPL `$` call. The harness notifies on exit.

- **Before the start** the runner checks the credentials and waits while the Memory Gate is closed, up to `--gate-wait` (1 h). `--time` starts after that.
- **Model:** `deepseek/deepseek-flash` with `--thinking high`. `low` suits an edit you can dictate.
- **Time limit:** a feature took 45–95 minutes, a check against a list 10–40, a located fix 1–10. A run cost 0.01–0.87 USD.
- **No approvals and no sandbox:** pi runs each command at once, and the Claude Code hooks do not see it. `rules.md` goes into its system prompt to stand in for them; it is text, so the diff review stays the control. Give pi trusted content only.
- **Context:** pi loads the `AGENTS.md` and `CLAUDE.md` files from `--cwd` upward and the repository's skills. It reads images, so it can check its own screenshots. It has no subagents.
- **Progress:** `progress.log` in `--out` gets a line as each tool call starts. Silence is mostly one long command, such as a test that waits at the Memory Gate.

## 3. Read the result

The last line of the output is one JSON object, also kept in `runs.jsonl`. pi itself exits 0 after a refused key or a wrong model, so trust `outcome` alone.

| Exit | `outcome` | Next |
| --- | --- | --- |
| 0 | `report` | Accept it (step 5) |
| 3 | `stopped` | Continue it (step 4). With no `session`, pi had not started: start it again |
| 4 | `timeout` | Read `progress.log` and `git status`, then continue with the remaining work and a new limit |
| 5 | `quota` | Tell the user: the DeepSeek account has no balance, or its rate limit is reached |
| 6 | `unavailable` | Do what `cause` says. A checkout from a plain `git worktree add` has an untrusted `mise.toml`, which hides the key |
| 75 | `blocked` | The Memory Gate stayed closed. Start again later |
| 1 | `error` | Read `cause` and `pi-stderr.txt` |

**No JSON line:** exit 2 is a wrong option. Otherwise something killed the runner too, as Claude Code does with background commands when memory is low: check the pid from `progress.log`, then continue the run.

`changed` lists the uncommitted files that differ from before the run, `commits` what pi committed, and `outside` the files that its write and edit tools touched beyond the worktree; a path that a shell command wrote is in `progress.log` only. `left` names the processes that pi left running, apart from macOS's own programs such as `sleep`: end by pid each that no other session uses.

## 4. Continue, or start fresh

`--continue` opens the newest session of the same `--out` and tells pi to read the diff first. Use it after a stop, and for a small fix batch:

```bash
node <skill dir>/pi-agent.mjs --cwd . --out .scratch/<task> --time 1h --continue --brief <absolute path to FOLLOWUP.md>
```

For a new round of work, take a new `--out` and a full brief: with 700,000–900,000 tokens of context, a turn cost twice what it cost in a fresh session on the same task.

A running pi takes no messages. To change its course, stop the runner by its task id, then continue with the new brief.

## 5. Accept the result

Follow [BRIEFS.md → Accept the result](../codex/BRIEFS.md#accept-the-result), with these additions:

1. Tick each numbered result against the diff, not the report. Read first what the report names as not proven: that part is honest, and an omission is silent.
2. Look in the diff for a second copy of a rule, and for a decision taken from the text of an error message.
3. Give the pull request to a verifier that did not write it. A fresh pi run can check a list, and its FAIL verdicts held up. Give work on a UI, a secret or a long run to a Claude verifier, with the uses that the brief did not name: those found blocking defects after three rounds of green proof.

## Rules

| Rule | What enforces it |
| --- | --- |
| Every run has checked credentials, an open Memory Gate where the workspace has one, `rules.md`, a time limit and a closed stdin | `pi-agent.mjs`, tested by `pi-agent.test.mjs` |
| A run counts as `report` only when its last message ended normally and has text | `pi-agent.mjs`, tested by `pi-agent.test.mjs` |
| A stop or the time limit ends pi and the command that it waits for, and still writes the summary | `pi-agent.mjs`, tested by `pi-agent.test.mjs` |
