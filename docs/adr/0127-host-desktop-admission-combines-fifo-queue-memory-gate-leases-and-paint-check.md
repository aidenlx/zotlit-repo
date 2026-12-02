# Host desktop admission combines FIFO queue, Memory Gate, Leases, and Paint Check

Host-desktop tools (docs walks, query measurements, startup measurements, UI diffs, manual `pnpm fixture open|dev`, and `pnpm desktop-slot run`) coordinate per user and machine under `/tmp/zotlit-desktop-<uid>/` (or OS temp on Windows, overridable via `ZOTLIT_DESKTOP_DIR`) through four mechanisms: a FIFO Desktop Queue with an Exclusive Hold, an arrival-order Memory Gate, progress-renewed Leases (with yield-on-demand for manual holds), and a macOS Paint Check. End-to-end Runs use isolated Run Containers instead ([ADR 0115](0115-the-end-to-end-run-runs-in-a-container-of-its-own.md)).

```text
pnpm test / verify / bare vitest run
  └─ Memory Gate (once per top-level invocation via ZOTLIT_MEMORY_GATE_ADMITTED)

host-desktop tool
  1. Paint Check (macOS awake display + unlocked session; manual holds warn only)
  2. Desktop Queue (FIFO, one hold per worktree, Exclusive Hold)
  3. Memory Gate (arrival order; waits under pressure only while another admitted run is active)
  4. Lease starts + caffeinate -d -i -w <pid> → run → release
```

## Decision

- **FIFO queue and Admission Deadline.** Waiters take FIFO tickets under a short sequence mutex and claim atomically; steps 1–3 share a default 9 min Admission Deadline, exiting `75` ("blocked at admission") with holder and queue details on expiry. The last wake schedules directly at the deadline when it precedes the next poll.
- **Arrival-order Memory Gate.** Checks macOS kernel memory pressure (Windows commit charge ≤ 1.25× physical via profile-less PowerShell; Linux used memory + swap ≤ 1.25× physical) with no fixed settle delay. Under pressure, a run waits only while another admitted run's live marker exists; when pressure comes solely from other apps, the run starts with a warning.
- **Progress-renewed Leases and yielding manual holds.** No hold takes a `--for` duration and `pnpm desktop-slot extend` is absent. Automated holders renew their silence Lease on progress (test/hook events, script steps, or child output) and self-terminate their process group with exit `76` on silence (12 min for `measure:startup`/`ui-diff`/`measure:query`, 22 min for docs walks, 15 min for wrapped child holders; 2 h hard cap). Manual holds (`pnpm desktop-slot run`, `pnpm fixture open|dev`) hold until a waiter needs the desktop, then receive 5 min notice before stopping with exit `76`. The head waiter evicts a hung holder 2 min past its Lease end after verifying both PID and process start time.
- **Paint Check and display assertion.** On macOS, automated host runs require an awake display (`system_profiler SPDisplaysDataType -json`) and an unlocked current-user session (`ioreg -n Root -d1 -a`), failing fast with exit `75` before starting a long gate and diagnosing again after a failed run. While admitted, `caffeinate -d -i -w <pid>` keeps display and system awake.
- **Shared admission core.** The Land Queue reuses the same admission mechanism with one slot and without the Memory Gate or Paint Check. Inherited tokens let child processes share a parent hold without releasing it early.

## Considered Options

- **Pool of N Desktop Slots for concurrent host-desktop e2e runs**: we tried running multiple e2e vaults concurrently inside one host Obsidian app, and dropped it in [ADR 0115](0115-the-end-to-end-run-runs-in-a-container-of-its-own.md) in favor of isolated Run Containers for `pnpm e2e` and an Exclusive Hold for host-desktop tools.
- **Un-deadlined lock (`zotlit-desktop.lock`)**: let a forgotten 4-hour manual hold silently exhaust agent timeouts.
- **Fixed-duration Leases (`--for`) and `extend`**: killed healthy runs that ran slightly over their guessed limit and left idle manual holds blocking waiters.
- **Fixed 30 s Memory Gate settle window**: delayed starts under normal memory pressure and let newer runs jump ahead of older waiters.
- **Per-`vitest run` Memory Gate**: would serialize ~17 parallel workspace packages; top-level admission covers child packages (capped at 2 concurrent packages locally and 1 on 4-core hosted runners).

## Consequences

- Exit code `75` means blocked at admission (not a test failure); exit code `76` means Lease silence or yielded manual hold.
- One-shot `obsidian-cli.ts` commands take no slot so debugging commands do not deadlock behind the active hold.
- Implementation and tests live in [desktop-slot.ts](../../packages/scripts/lib/desktop-slot.ts), [desktop-paint.ts](../../packages/scripts/lib/desktop-paint.ts), [desktop-slot.ts script](../../packages/scripts/scripts/desktop-slot.ts), and [memory-gate.ts](../../packages/scripts/scripts/memory-gate.ts).
