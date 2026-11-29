---
name: agy
description: Delegate research, a second-opinion review or implementation to Google's Antigravity CLI (agy, Gemini 4 Neon) while Claude stays the lead. Use for web and repository research, a review from a model outside the Claude family, a scoped code change, continuing an agy run, or any task the user says to hand to agy or Gemini.
---

# agy as the worker

Claude is the **lead**: it owns the brief, every decision, the review and the commit. agy executes. An agy report is a claim; the lead's review turns it into a fact.

## 1. Write the brief

Write it as [BRIEFS.md](../codex/BRIEFS.md) describes, with the contract of its kind: research, review or implementation. The implementation brief says "do not commit": the guard below blocks `git commit`, and the lead commits. Two of its working rules carry agy's own limits:

- **One turn:** print mode ends with agy's first final message. Work handed to a subagent or a background command can miss the report: a backgrounded `sleep` left agy idle until the time limit ended the run.
- **Scratch in the worktree:** agy's file tools cannot ask for approval in headless mode, so a write outside the workspace is auto-denied, and the run ends with an empty report.

## 2. Run it

From the worktree the work belongs to, with `<skill dir>` the folder of this file:

```bash
agy -p "Read <absolute path to BRIEF.md> and carry it out exactly." \
  --model gemini-4-neon-high --settings <skill dir>/guard.json \
  --output-format stream-json --print-timeout 40m \
  < /dev/null > .scratch/<task>/events.jsonl 2> .scratch/<task>/agy-log.txt
```

Run it in the background: `run_in_background` in Bash, or `.timeout(3000)` on the REPL `$` call; the harness notifies on exit. Shell wrapper text that names `git` makes a worktree-isolated session refuse the launch: keep the command as written, with the brief in its file.

- **Workspace:** agy works in the directory it starts in and loads that directory's `AGENTS.md`. Add `--add-dir <dir>` for each other directory it must write.
- **Model:** Gemini 4 Neon, `gemini-4-neon-<low|medium|high|xhigh>`. `high` suits most work, `xhigh` a hard review or design, `medium` a lookup. Use the model the user names; `agy models` lists them.
- **Time limit:** always set `--print-timeout`; its default of `0` waits for ever. Use the brief's time limit; without one, take 20–40 minutes for research and review, and up to 60 for implementation.
- **Permissions:** run in agy's default mode. Its commands start in a terminal sandbox (no network, no `pnpm`, no git data outside the worktree), and agy's own reviewer decides, command by command, whether one may run outside it. In the trials it let out `pnpm` tests, `git` in a `wt` worktree, `gh` and network calls, and refused one `gh release view`; a refused command returns `permission check failed for unsandboxed …` to agy, and the run goes on. `guard.json` adds deny rules for commits, pushes, history rewrites, `git stash` and pull-request changes. The rules match a command's plain prefix only (`git -C . commit` and `sh -c '…'` pass), so they catch slips; the brief and the lead's diff review stay the control. The auto-mode classifier denies `--dangerously-skip-permissions`, and `--mode auto` falls back to the default mode on this account.
- **Untrusted content** (a stranger's pull request): add `--sandbox`. In the trials it blocked `pnpm`, `curl`, writes outside the workspace and `read_url_content`, and `gh` failed on its unreadable config in one of two runs. It narrows what injected text can do, and suits a read-only review only.
- **Waiting:** end the turn or do other work until the exit notice arrives, then read the result.
- **Progress:** when the user asks how the run goes, arm `Monitor` on `tail -n +1 -F .scratch/<task>/events.jsonl | jq --unbuffered -r -f <skill dir>/progress.jq`: one line per finished tool call (`DONE` or `ERROR`), then the outcome.

## 3. Read the result

```bash
jq -c 'select(.event == "result").result | {status, finished_reason, conversation_id, denied_actions, error}' .scratch/<task>/events.jsonl
jq -r 'select(.event == "result").result.response' .scratch/<task>/events.jsonl > .scratch/<task>/report.md
```

| Exit | Result | Meaning | Next |
| --- | --- | --- | --- |
| 0 | `SUCCESS`, a response | The run ended with its report | Accept it (step 5) |
| 0 | `SUCCESS`, empty response, `denied_actions` | A tool was auto-denied, and the run stopped | Continue the conversation, and ask for the report so far and the step that was denied |
| 3 | `ERROR`, `finished_reason: print_timeout` | The time limit ended the run; the response is partial | Read `git status`, then ask the user before more quota goes to it: continue with the remaining work and a new limit, or stop |
| 3 | `ERROR`, `RESOURCE_EXHAUSTED` (429) in `agy-log.txt` | The agy quota ran out | Tell the user the reset time the error names; continue after it |
| other | `ERROR` | agy failed | Read `agy-log.txt`; an unknown model lists the valid ids |

## A quick question

For one factual question with no repository work, such as a second opinion on a claim, skip the brief and wait in the foreground:

```bash
agy -p "<question>" --model gemini-4-neon-low --output-format json --print-timeout 2m < /dev/null | jq -r .response
```

Treat the answer as a claim to check, as with any report.

## 4. Continue a run

The `conversation_id` of the result continues the run with its context: a fix batch, a changed brief, a denied step.

```bash
agy -p "Read <absolute path to FOLLOWUP.md> and carry it out exactly." --conversation <conversation id> \
  --model gemini-4-neon-high --settings <skill dir>/guard.json \
  --output-format stream-json --print-timeout 40m \
  < /dev/null > .scratch/<task>/followup-events.jsonl 2> .scratch/<task>/followup-log.txt
```

The follow-up brief holds the findings to fix or the changed requirement; the conversation knows the rest. A running agy takes no messages: to change its course, stop the process, then continue with the new brief and a line to re-read the worktree's `git diff`.

## 5. Accept the result

Follow [BRIEFS.md → Accept the result](../codex/BRIEFS.md#accept-the-result).
