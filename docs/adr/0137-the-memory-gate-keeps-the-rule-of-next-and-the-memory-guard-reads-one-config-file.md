# The Memory Gate keeps the rule of next, and the Memory Guard reads one config file

By default the Memory Gate refuses what it refused before 2026-12-12. On macOS a run waits while `kern.memorystatus_vm_pressure_level` is warning or critical and another admitted run is still running; with no other admitted run, it starts with a warning. On Linux and Windows a run waits while committed memory is above 1.25 times physical memory, or a cgroup uses more than 90% of its limit, and another admitted run is still running. The operator sets these limits in one file, `~/.config/zotlit/memory.json` (`ZOTLIT_MEMORY_CONFIG` names another path). The gate, `memory-gate.ts --probe` and the Memory Guard read it. An absent file gives the defaults.

The Memory Guard (`node packages/config/memory-guard.ts`) is a launchd agent. The setup of ZotLit Home copies `memory-guard.ts` and `memory-host.ts` to `~/Library/Application Support/ZotLit/memory-guard/` and runs them with Node 26, so the two files import only `node:` modules. Every 5 s the guard reads the memory and the process table once. It logs each reading at warning or above. It ends admitted runs only when `guardEndsRuns` is true. It sends SIGTERM to each stray ZotLit Android emulator. It writes each end as one JSON line to `memory-guard-ends.jsonl` in the state directory, and `--probe` prints the last three.

Decided on 2026-12-12. A `pkill` by an agent caused the crash at 05:22 UTC, not a shortage of memory. The jetsam reports of that day are snapshots of a limit for each process. No measured failure supports a stricter gate, and the operator asked for more concurrent runs on the 32 GB Mac.

## Config keys

| Key                         | Default     | Meaning                                                                                                                      |
| --------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `gatePressureLevel`         | `"warning"` | On macOS, a new run waits while the pressure level is at or above it (`"warning"` or `"critical"`).                          |
| `gateCompressorPercent`     | `null`      | A number: on macOS, a new run also waits while the compressor holds at least this percent of physical memory.                |
| `loneRunWaits`              | `false`     | `true`: on macOS, a run waits under pressure also when no other admitted run runs.                                           |
| `cpuSlots`                  | `null`      | A whole number: a run waits while the CPU slots of the admitted runs and its own would be more than this. See CPU slots.     |
| `maxCommitRatio`            | `1.25`      | Linux and Windows: the limit of committed memory over physical memory.                                                       |
| `maxCgroupUsagePercent`     | `90`        | Linux: the limit of the use of a cgroup, as a percent of its limit.                                                          |
| `guardLogPressureLevel`     | `"warning"` | The guard logs each reading at or above this level.                                                                          |
| `guardEndsRuns`             | `false`     | `true`: at critical on `guardCriticalSamples` readings in a row, the guard ends the newest admitted run and its descendants. |
| `guardCriticalSamples`      | `2`         | Critical readings in a row before the guard ends a run.                                                                      |
| `guardPollSeconds`          | `5`         | Seconds between two readings.                                                                                                |
| `guardSpacingSeconds`       | `15`        | Seconds after the guard ends a run before it ends the next.                                                                  |
| `guardKillAfterSeconds`     | `10`        | Seconds after SIGTERM before SIGKILL to each process of an ended run that still runs.                                        |
| `endStrayEmulators`         | `true`      | The guard sends SIGTERM to a stray ZotLit emulator.                                                                          |
| `strayEmulatorGraceSeconds` | `60`        | The age of a stray emulator before it gets SIGTERM.                                                                          |

A key with a wrong type, or an unknown key, keeps its default. The probe and the guard print the key and the file; the gate prints one warning line. `node packages/config/memory-guard.ts --init-config` writes the file with each default when it does not exist.

## CPU slots

Added on 2026-12-13. On the shared 12-CPU Mac, the gate admitted 5 runs at the median and 11 at most at one time (2026-12-12, 15:37 to 16:23 UTC), with 18 to 55 Vitest processes and a mean load of 53. Tests that take less than 1 s alone timed out at 5 s. Memory was not the limit, so a memory rule cannot stop this.

- Each admission states a width in CPU slots. The gate writes the width in `memory-running/<pid>`. An empty or unreadable marker counts as 1 slot, so a run of an older gate still counts.
- With `cpuSlots` set, the run at the head of the queue starts when the widths of the live admitted runs plus its own width are at most `cpuSlots`. A run wider than `cpuSlots` starts when no other admitted run is live. The memory rule does not change. The wait text names the slots, such as "8 of 10 CPU slots in use, and this run needs 4".
- Backfill (added on 2026-12-15). At 08:15 UTC, 14 runs waited behind one `pnpm verify` run of width 8 while one run of width 4 ran and 50% of memory was free. Now, when a queued run does not fit in the free CPU slots, a later run that fits may start before it. The runs that pass keep their FIFO order. A run passes a ticket only for `BACKFILL_BOUND_MS` (2 min) after the ticket entered the queue. After that, each later run waits until that run starts, with the wait text "behind pid N, which has waited 2 min, so no later run starts before it". So a run wider than `cpuSlots` also starts: the narrow runs end, and no new one passes it. A ticket of an older gate has no width, and the runs behind it keep strict FIFO. With `cpuSlots` at `null`, the queue is strict FIFO.
- A waiting run reads the config file again at each check, so a change of `cpuSlots` or `gatePressureLevel` applies to the runs that wait already. The gate prints a config problem again only when the problems change.
- `null` (the default) keeps the rule before this change. The operator set 10 on the development Mac on 2026-12-13, 24 on 2026-12-15 and 16 on 2026-12-17. In 30 hours of samples at 24, the median CPU idle was 42% with 9 to 12 slots in use, 15% with 13 to 16, and below 1% above 16. Each of the 69 test time-outs that two sessions logged in that time fell in a run with more than 16 slots in use.
- A run with `ZOTLIT_MEMORY_GATE=off` does not wait and counts as 1 slot.
- `memory-gate.ts --probe --width <n>` (default 4) also checks the slots: it prints "CPU slots in use: N of M" and reports closed, with exit 75, when a run of that width would wait. The advice of exit 75 names `--probe --width` with the width of the run.

| Admission                               | Width                                                                                         |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| Vitest global setup                     | The test files of the run plus 1, at most its `maxWorkers` (4 in `testDefaults`)              |
| `pnpm verify`                           | Turbo test concurrency times 4: 8 locally, 4 in CI. One admission holds every step of the run |
| `memory-gate.ts -- <command>`           | `--width`, default 4. `pnpm test:all` gives 8                                                 |
| Run Container (`pnpm e2e`)              | `RUN_CONTAINER_CPUS` (4). A performance run also measures alone                               |
| Desktop Slot                            | 2: one Vitest worker (`fileParallelism: false`) and the one desktop app that it drives        |
| Emulator Slot, `recordAdmittedRun` call | 1                                                                                             |

A Vitest run of one file takes 2 slots (since 2026-12-17): its main process and one worker. Before, it took 4, and in a sample on that day such a run used 0.2 to 0.8 cores on average. The file count comes from `vitest.state.getPaths()`, which Vitest marks experimental; a Vitest with no count gives the width of `maxWorkers`.

Playwright runs and builds stay outside the gate.

## The kernel source of each signal

The source is the public tag xnu-12377.121.6. The Mac runs a newer xnu that has no public tag, so the formulas are a model; the values below match live readings.

- **Pressure level.** `kern.memorystatus_vm_pressure_level` gives 1 (normal), 2 (warning) or 4 (critical): `NOTE_MEMORYSTATUS_PRESSURE_*` in `bsd/sys/event_private.h`, through `bsd/kern/kern_memorystatus_notify.c`. With the compressor active, A is the active, inactive, free and speculative pages and C the pages of the compressor (`osfmk/vm/vm_pageout.c`). Warning starts when A falls below C. Critical starts when A falls below about 0.52 C, or the compressor is near its space limit. The level goes back to normal when A is above 1.5 C.
- **Free percent.** `kern.memorystatus_level` is A as a percent of physical memory (`vm_pressure_response()` in `vm_pageout.c`). The probe prints it as "free N%".
- **Compressor share.** `vm_stat` "Pages occupied by compressor" times the page size, over `hw.memsize`. No kernel rule acts on this share, so `gateCompressorPercent` is a heuristic of the operator and is off by default.
- **Swap.** `vm.swapusage` "free" is only the unused part of the swap files that exist. macOS adds a file of 256 MiB to 1 GiB when less than about 256 MiB is free, up to 100 files (`osfmk/vm/vm_compressor_backing_store.c`). A small free value is normal, so no rule reads swap.
- **What macOS ends.** The macOS kernel has no jetsam for a page shortage: `config/MASTER.arm64.MacOSX` has no `jetsam` option. At critical it purges caches. It kills a process only when the zone map, the compressor or the swap is exhausted (`bsd/kern/kern_memorystatus_policy.c`).

## Considered options

- **Close the gate at a compressor share of 25%, and keep a lone run waiting** (the first commits of this decision): no measured failure supports it. The jetsam report of 12:31 local shows a compressor share of 32%; at level 1 the default gate admits a run, as it did before. Kept as `gateCompressorPercent` and `loneRunWaits`.
- **Free swap as a critical signal**: a Mac with no swap file reads 0 MB free, and the guard ended each run that the gate admitted.
- **The guard ends runs by default**: the crash was not caused by memory, so the default only logs. Kept as `guardEndsRuns`.
- **A stray emulator is one outside the process tree of an admitted run**: that spares a second emulator in the same run, and an emulator that stays after its holder released the device. A record of the holder is the rule.
- **Limits as constants in the code**: the operator would edit the code to change a limit.

## Consequences

- A marker of an admitted run counts only when its process started at or before the marker was written. The start is now minus (etime + 1) s, from `ps -axo pid=,ppid=,etime=,command=`. The guard removes a marker of a reused pid and sends it no signal. It sends SIGKILL once, only to a pid whose start did not change.
- `ps` gives etime in whole seconds, rounded, so the guard can read an age up to 2 s too high. Two starts are the same within 2 s, and a record matches within 3 s.
- Each process that the gate admits, `pnpm verify` included, listens for SIGTERM. With a note of the guard it prints the reason and exits 75. Without a note it exits 143, unless another listener handles SIGTERM.
- `ZOTLIT_MEMORY_GATE=off` skips the wait and the memory reading, and still records the run, so the probe counts it and the guard can end it.
- A ZotLit emulator is held only when `<state dir>/memory-emulators/<qemu pid>.json` (`recordEmulator` of `@zotlit/config/memory-host`) names a live holder and the start of that qemu process. The holder is the process that holds the device slot, such as the Vitest process of `pnpm e2e:mobile`; the Memory Gate does not admit it, so an admitted run is not the test. Code that starts an emulator with no record loses it after `strayEmulatorGraceSeconds`.
