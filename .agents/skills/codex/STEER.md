# Steer a Codex run

`codex-agent.mjs` in this folder runs one Codex thread on a private `codex app-server`, so the lead can watch the run and send it messages while it works, as with a Claude subagent. Use it in place of `codex exec` when the work can need steering.

```bash
node <repo>/.agents/skills/codex/codex-agent.mjs --cwd <worktree> --out <repo>/.scratch/<task>/agent \
  --effort high --add-dir <main checkout>/.git --add-dir <repo>/.scratch/<task> \
  --prompt "Read <absolute path to BRIEF.md> and carry it out exactly."
```

- **Launch:** run it in the background: `run_in_background` in Bash, or a short `.timeout(3000)` on the `$` call in the REPL. `--help` prints the options.
- **Notifications:** arm `Monitor` on `tail -n +1 -F <out>/progress.log`. A monitor ends at its deadline (one hour at most). To re-arm it, count the lines of `progress.log` (N) and tail from the next one: `tail -n +<N+1> -F`. The runner keeps working while no monitor reads the file.
- **Filter:** to pass only some lines to the monitor, end the pipe with one `rg --line-buffered '<pattern>'` (add `-o` and a trailing `.{0,500}` to shorten a line). Each stage after `tail` must flush per line: `cut`, `sed` and `awk` block-buffer on a pipe, and the monitor then stays silent past the end of the turn.
- **Lines to wait for** (each starts with the time):
  - `thread <id> model <m> sandbox <…>`: the thread runs.
  - `turn <n> started`, then `turn <n> <status>: idle, waiting for inbox.txt` at its end. The status is `completed`, `interrupted` or `failed`.
  - `codex: <message>` with the full message on one line, `started: <command>`, `ran (exit <code>): <command>` and `edited: <files>`.
  - `auto review approved` or `auto review denied`, with the risk and the reason.
  - `steer delivered to the running turn: <text>`, `new turn from inbox: <text>`, or `inbox error: <reason>` for a message that did not arrive.
- **Steer:** append one line per message to `<out>/inbox.txt`. During a turn, the line joins that turn: Codex reads it at its next model step, after the command that runs now. Between turns, or when the turn ends first, the line starts a new turn in the same thread.
- **Stop:** `/interrupt` ends the current turn; a shell command that runs continues to its end. `/exit` stops the app-server and its commands. After the review, send `/exit`: the runner waits for messages until then.
- **Approvals:** the thread runs as `--approve-for-me` does: `workspace-write` sandbox, `on-request` approvals, `auto_review` reviewer. The sandbox can write `--cwd` and the writable roots that the `thread` line shows. The reviewer reads inbox text as the user's permission, so it approves a command that a lead's line names. Name commands in a steer only when the user agreed to them. `--desktop` sets `danger-full-access` in place of these settings, as `-p desktop` does. The runner declines an approval request that reaches it and prints `request … declined`.
- **Options:** `--model` selects the model (the config's `model` by default). `--effort` sets the reasoning effort: `low`, `medium`, `high` or `xhigh`. `--add-dir` adds a directory to the writable roots of the config. `--fast` selects the `priority` service tier. `--resume <thread id>` continues a kept session, from the `thread-id` file or the `session id` of a `codex exec` log, with `--prompt` as its next turn. Give a resume a new `--out` so its files start empty.
- **Files in `<out>`:** `progress.log`; `events.jsonl` (the full app-server stream); `turn-<n>.md` (the last Codex message of turn n, such as the brief report of turn 1); `codex-last.md` (the last message of the latest turn); `thread-id`; `stderr.txt`.
- **Queue:** `codex queue` adds a message as the next turn of a session, which a `codex exec` run ends before. For steering, use this runner.
