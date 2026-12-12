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
