# On macOS the Memory Gate reads the compressor, and a Memory Guard ends runs

On macOS the Memory Gate is closed while the memory pressure level is above normal or the memory compressor holds 25% or more of the memory, and a run waits while the gate is closed, also when no other admitted run is running. The Memory Guard (`memory-gate.ts --guard`, a launchd agent that `mise run setup` of ZotLit Home installs) ends the newest admitted run while memory is critical: the pressure level is critical, the compressor holds 33% or more of the memory, or less than 256 MB of swap is free. It ends the next run 15 s later when memory is still critical. Each ended run prints why and exits 75. `memory-gate.ts --probe` prints the verdict with the numbers and the largest holders, for the hook that refuses a new subagent. Decided after 2026-12-12 at 13:22 local, when macOS ended five Claude sessions, Raycast and Bitwarden while test runs, the Docker VM and the Android emulator held the memory.

## Considered options

- **The pressure level alone** (the earlier rule of [ADR 0127](0127-host-desktop-admission-combines-fifo-queue-memory-gate-leases-and-paint-check.md)): on 2026-12-12 at 05:47 UTC the level was normal while the compressor held 38% of the memory and the Docker VM held 12 GB on the host with 0.55 GB in use. The jetsam report of 12:31 local, 50 minutes before the crash, shows the compressor at 32%; the reports of 13:11 and of 2026-12-11 14:49 show 21% and 20%.
- **A lone run starts with a warning** (ADR 0127): kept on Linux and Windows, where a container or a CI host has the machine to itself. On the Mac, sessions, VMs and the runs of other repositories share the memory, so no other admitted run does not mean free memory. At 13:46 local a lone Vitest run started under the level warning.
- **Free swap as the signal of the gate**: macOS adds swap files while the disk has space, so free swap stays near 1 GB for hours with no failure. It is a critical signal of the guard only.
- **macOS chooses the victims**: jetsam ended the sessions, not the test runs.

## Consequences

- A run of a session that already holds memory waits up to the Admission Deadline and exits 75 while the compressor stays at 25% or more. The memory of a VM that keeps the pages it touched, such as the Docker VM under the Apple Virtualization framework, keeps the gate closed until the VM gives the memory back or stops.
- The guard ends only the runs that the gate admitted. Memory that a session, a GUI app, a VM or a run outside the gate takes stays outside its reach; the gate counts that memory, and the hook refuses a new subagent.
- The guard sends SIGTERM to the admitted process and to each of its descendants, and SIGKILL 10 s later to each of them that still runs. A pid that macOS gives to a new process within those 10 s can get the SIGKILL; there is no guard for it, because macOS gives pids again only after it wraps at 99,999.
