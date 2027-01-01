# Fixture

The generated, disposable test environment for ZotLit — Zotero data, a Zotero
profile, and an Obsidian vault built from one committed spec — and the
vocabulary around building and consuming it.

## Language

**The Fixture**:
The one generated test environment: a Zotero data directory, a Zotero profile,
and an Obsidian vault, all derived from the Fixture Spec and disposable.
_Avoid_: acceptance fixture, standard fixture, test fixture

**Fixture Spec**:
The committed, reviewable description of the Fixture's semantic content — the
single source of truth every build reproduces.
_Avoid_: fixture data, seed data

**Fixture Vault**:
The generated Obsidian vault whose Literature Notes reference only items that
exist in the Fixture's Zotero data.
_Avoid_: zt-vault, test vault

**Mobile Fixture**:
The Fixture Vault for the Mobile host, with its library served by the Fixture
Web API.
_Avoid_: phone fixture, mobile test vault

**Fixture Web API**:
The one fake Zotero Web API that serves the Fixture's library and the data sets
of tests, benchmarks, and End-to-end Runs.
_Avoid_: mock Zotero API

**Development Vault**:
The per-worktree Obsidian vault seeded from the Fixture Vault for manual
development and Paired Runs.
_Avoid_: dev vault, test vault

**Host Vault**:
An open Obsidian vault that provides the application access needed to prepare
a Development Vault.

**Scope Case**:
A named, saved Library Scope state (all, available, partial, unavailable).

**Vault Case**:
A named, saved Fixture Vault state beside the Library Scope — settings file,
notes, Profiles, and template files (configured, fresh, upgrader, demo, graph, docs).
_Avoid_: vault preset, vault scenario

**End-to-end Run**:
The plugin running in a real Obsidian window, reading the Fixture's Zotero
data directory from disk.
_Avoid_: acceptance run (for the automated flavor), e2e test (for the manual flavor)

**Paired Zotero**:
A real Zotero 10 or 11 instance — the live counterpart of the Fixture Vault during
development.
_Avoid_: test Zotero, dev Zotero, fixture instance

**Paired Run**:
A session with Paired Zotero and a vault open together on the same Fixture: a
Development Vault for manual work, or a vault the End-to-end Run opens and
disposes.
_Avoid_: smoke run, manual End-to-end Run

**Run Container**:
The container that holds one End-to-end Run: its own display, Obsidian, Paired
Zotero, vault and copy of the worktree, from the one pinned image that the Mac
and Linux CI share. Only the run's evidence leaves it.
_Avoid_: e2e sandbox, test VM, Docker run

**Stress Build**:
An on-demand Fixture build scaled to a large synthetic item count for
performance testing.
_Avoid_: perf fixture, large fixture

## Desktop admission

**Desktop Slot**:
One of a few places to drive the developer's one desktop Obsidian app, shared
across every clone, worktree, and session of the user on this machine. Each
holder drives its own vault, and a worktree holds at most one slot at a time. A
Paired Zotero joins a hold only when the hold opens a vault in that app;
Zotero-only work takes no slot.
_Avoid_: desktop lock, desktop mutex

**Exclusive Hold**:
A hold of every Desktop Slot at once, for work that needs the whole app to
itself, such as timing a query or capturing the screen.
_Avoid_: global lock, full lock

**Desktop Queue**:
The ordered line of waiters for a Desktop Slot. When a slot frees, the waiter
at its head takes it once the Memory Gate lets it in; while every waiter ahead
waits for the Memory Gate, a later waiter that the gate lets in may take it.
_Avoid_: lock waiters, wait list

**Lease**:
What keeps a hung or forgotten holder from keeping its Desktop Slot forever.
An automated holder's Lease is a silence limit: each sign of progress moves its
end to now plus that limit, under a cap on total time. A manual hold's Lease
has no end until a run waits for its slot; it then ends after a notice. A
holder whose Lease ends loses the slot.
_Avoid_: timeout, hold limit, duration

**Silence Limit**:
How long an automated holder may go without a sign of progress, such as a test
case that starts or a line of a child command's output, before its Lease ends.
Each kind of holder has one, longer than the longest quiet step of its healthy
runs.
_Avoid_: idle timeout, heartbeat timeout

**Notice**:
The period a manual hold keeps its Desktop Slot after a waiter that needs the
slot asks for it; the hold prints who waits and when it ends, then ends. A
hold of a Device Slot gets one only from a run that asks for it with a flag.
_Avoid_: preemption warning, grace period

**Device Slot**:
The place to drive the one Obsidian of a phone or an emulator, shared across
every clone, worktree, and session of the user on this machine. Each device has
one slot and one **Device Queue**. A task holds the slot from its first write to
its last read. A task that can use any device of a platform waits in the Device
Queue of each one, and takes the first that is free. A device that the Mac
cannot reach is unreachable, not in use.
_Avoid_: phone lock, device lock

**Paint Check**:
The admission check that the desktop can paint a window now: one display is
awake and the user's session is not locked. A run that needs a painted window
does not start without it, and is blocked at admission, not failed.
_Avoid_: display check, screen check

**Admission Deadline**:
How long a waiter will wait, at the Desktop Queue and the Memory Gate combined,
before giving up and reporting who is ahead of it.
_Avoid_: lock timeout, wait timeout

**Memory Gate**:
The machine-wide check that admits a heavy run (a test invocation or an
End-to-end Run) while the OS reports that memory can grow, in a fair order
across Gate Owners: the waiting runs rank by the start of their owner's turn,
the later of its last admission and the arrival of its first waiting run, and
then by arrival, so the first waiting run of an owner waits for at most one
run of each other owner. Under memory pressure (on
macOS, the kernel level warning or critical) a run waits only while another
admitted run is still running; with none running it starts with a warning.
Each run states a width in CPU slots; with `cpuSlots` set, a run also waits
while the widths of the admitted runs and its own would be more than
`cpuSlots`, and with `ownerSlots` set, while a run of another owner waits, it
waits while its owner's admitted widths and its own would be more than
`ownerSlots`. A run that waits for slots lets later-ranked runs that fit start
first for 2 minutes; after that it reserves its width. The operator changes
its limits in `~/.config/zotlit/memory.json`. An admitted run counts as
running until its process exits, also with the gate off, where it counts as 1
CPU slot.
_Avoid_: memory lock, memory slot

**Gate Owner**:
Who a run at the Memory Gate belongs to: `ZOTLIT_GATE_OWNER` when it is set,
otherwise the nearest Claude Code session above the run, by pid and start
time, otherwise the run itself. `memory-gate.ts --probe` prints the admitted
slots and queued runs of each owner.
_Avoid_: session slot, tenant

**Memory Guard**:
The macOS agent that logs each reading of memory pressure and ends each stray
ZotLit Android emulator. It ends admitted runs, newest first, at critical
memory only when the config file turns that on. An ended run prints why and
exits 75, as a run that the Memory Gate blocks does.
_Avoid_: OOM killer, memory watchdog

**Disk Gate**:
The check that admits an End-to-end Run or a Linux test run only while the
disk has enough free space for its caches. A run that it refuses is blocked at
admission, not failed.
_Avoid_: disk check, space check

## Releasing

**Version Commit**:
The commit that `pnpm release` makes on a release branch: the new app
versions, the lockfile, and for a stable plugin release the root
`manifest.json` and `versions.json`. It reaches `next` or `stable` through
its Release PR, a beta and a stable release alike; its version picks the line.
_Avoid_: version bump

**Stable Hotfix**:
A stable patch release from `stable`, for when `next` holds work that must not
ship. The fix and the Version Commit reach `stable` through pull requests, and
`release.yml` publishes it. The fix reaches `next` in a pull request of its own.
_Avoid_: local hotfix

**Publish**:
What `release.yml` does for a product whose version `next` or `stable` gained:
the steps of `pnpm release:publish`, which end with the release tag in the
source repository. Each step skips what an earlier publish of the same
version finished.
_Avoid_: deploy, cut a release

**Package Store**:
`packages.zotlit.com`, which keeps the bundle of each plugin release at an
address with the plugin's name and the full SHA of the source commit. It never
replaces a file. Its Worker is `workers/packages` of `zotlit-admin`.
_Avoid_: registry, npm

**Shell Commit**:
The commit of a generated shell on the line's branch of the publish
repository (`beta` or `main`). The version tag starts the publish repository's
release workflow. A beta pushes its branch and tag in one atomic push. A stable
version pushes its tag, and moves `main` after the release is public.
_Avoid_: release commit, publish commit
