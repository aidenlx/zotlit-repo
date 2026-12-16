# Rules for this run

The Claude Code hooks that the workspace `CLAUDE.md` names under "What enforces it" do not see your commands. Keep each of its rules on secrets, processes, downloads and memory yourself.

- **Files:** write inside the worktree. Scratch files, clones and temporary worktrees go in its `.scratch/`, in place of `/tmp`.
- **Secrets:** name a key by its variable, and check that it is set by its length. Your output and your session file keep each value that you print.
- **Processes:** record the pid when you start a process, and end it with `kill <pid>` before your report.
- **Memory Gate:** a test run waits in line for this Mac with no output. Give such a command a timeout of 3600 seconds. Exit 75 means blocked, not failed: run it again later, and report it as blocked when it stays so.
- **Load:** other sessions share this Mac. Run one build or test command at a time, and put at most two CPUs under an artificial load.
- **Git:** commit, push, open a pull request or comment only where the brief says so. Write a commit message about the change and its checks, with no line about an AI tool. To set work aside, copy it into `.scratch/`: every worktree shares one `git stash`.
- **Report:** your final message is the report. Write it after the last command has ended, and give each numbered result of the brief its own line, also one that you left out.
