# Host desktop admission combines FIFO queue, Memory Gate, Leases, and Paint Check

Host-desktop tools (docs walks, query and startup measurements, UI diffs and manual Fixture sessions) share one display and the memory of the machine, and several agents start them at the same time. They coordinate for each user and machine through a FIFO Desktop Queue with an Exclusive Hold, a Memory Gate in arrival order, Leases that progress renews, and a macOS Paint Check, all under one Admission Deadline, so a blocked run says that it is blocked, and a stuck or forgotten holder cannot hold the desktop. End-to-end Runs use Run Containers instead ([ADR 0115](0115-the-end-to-end-run-runs-in-a-container-of-its-own.md)).

## Considered Options

- **A pool of Desktop Slots for concurrent e2e runs in one Obsidian app**: dropped in [ADR 0115](0115-the-end-to-end-run-runs-in-a-container-of-its-own.md) for Run Containers.
- **A lock with no deadline**: a forgotten manual hold of four hours used up the timeouts of the agents that waited.
- **Leases of a fixed duration (`--for`) with `extend`**: killed healthy runs that took a little longer than the guess, and idle manual holds blocked the waiters.
- **A fixed 30 s settle time in the Memory Gate**: delayed starts under normal memory pressure and let newer runs start before older waiters.
- **A Memory Gate for each `vitest run`**: would serialize the parallel workspace packages; one admission at the top level covers the child packages.

## Consequences

- One-shot `obsidian-cli.ts` commands take no slot, so a debugging command does not wait behind the hold that it debugs.
