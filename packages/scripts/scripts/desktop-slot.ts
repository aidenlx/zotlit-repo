#!/usr/bin/env node

import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  DESKTOP_DIR_ENV,
  desktopStateDir,
  MEMORY_GATE_ENV,
} from "@zotlit/config/memory-gate";

import { DESKTOP_PAINT_ENV } from "#desktop-paint";
import {
  acquireDesktopSlotOrExit,
  ADMISSION_DEADLINE_MS,
  DESKTOP_ADMISSION,
  DESKTOP_SLOT_ENV,
  DESKTOP_WAIT_ENV,
  describeStatus,
  EVICTION_GRACE_MS,
  evictDesktopSlot,
  EXIT_ADMISSION_BLOCKED,
  EXIT_LEASE_ENDED,
  formatDuration,
  KILL_AFTER_MS,
  MAX_LEASE_MS,
  NOTICE_MS,
  parseDuration,
  readDesktopSlotStatus,
  removedExtend,
  removedLeaseFlag,
  SILENCE_LIMIT_MS,
} from "#desktop-slot";
import { EXIT_AGENT_ON_HOST, HOST_OBSIDIAN_ENV } from "#host-obsidian";
import { runHeld } from "#slot-run";

const EXIT_USAGE = 2;

const epilogue = `Host tools share one Desktop Slot across all clones, worktrees, and sessions. A holder joins the Desktop Queue in first-in, first-out order. At its turn, with the slot free, it asks the Memory Gate once per poll, and takes an Exclusive Hold only when the gate lets it in; its Lease then starts. A waiter never holds the slot while it waits for the gate: while the waiters ahead wait for the gate, a later waiter that the gate lets in takes the free slot. The End-to-end Run uses its own container and takes no Desktop Slot.

Paint Check: before it joins the queue, a holder asks macOS whether the desktop can paint a window (an awake display and an unlocked session). An automated host run (measure:startup, measure:query, a docs walk) does not start without one and exits ${EXIT_ADMISSION_BLOCKED}; a manual hold (run, pnpm fixture open|dev) starts with a warning. While a hold lasts, caffeinate -d -i keeps the display and the system awake.

Exit codes:
  ${EXIT_ADMISSION_BLOCKED}   the Admission Deadline passed; blocked at admission, not a failure.
       The message names every holder and the waiters ahead.
  ${EXIT_LEASE_ENDED}   the Lease ended; run ended the command's process group.
  ${EXIT_AGENT_ON_HOST}   an agent asks for the slot outside a Run Container; the message says what to do instead.
  ${EXIT_USAGE}    usage error.
  run otherwise exits with the command's code, or 128 plus the signal number.

Admission Deadline: ${formatDuration(ADMISSION_DEADLINE_MS)} by default, for the queue, a slot, and the Memory Gate together.
Lease of an automated holder: each sign of progress (a test case or hook of host Vitest, a measurement step) moves its end to now plus a silence limit: measure:startup ${formatDuration(SILENCE_LIMIT_MS.e2e)}; a docs walk ${formatDuration(SILENCE_LIMIT_MS.docsWalk)}; measure:query ${formatDuration(SILENCE_LIMIT_MS.measureQuery)}. A healthy run is never ended; a silent one ends with exit ${EXIT_LEASE_ENDED} and says how long it was silent and what its last progress was. No automated holder keeps a slot more than ${formatDuration(MAX_LEASE_MS)} after admission.
Lease of a manual hold (run, pnpm fixture open|dev): no end while no run waits. When the head waiter cannot get the Desktop Slot because a manual holder has it, that holder gets ${formatDuration(NOTICE_MS)} of notice: it prints who waits and when it ends, then ends its command's process group with exit ${EXIT_LEASE_ENDED}. If no run waits at the end of the notice, the hold goes on. An automated holder never yields.
A holder that outlives its Lease end by ${formatDuration(EVICTION_GRACE_MS)} is evicted by the head waiter: SIGTERM to its process group, SIGKILL after ${formatDuration(KILL_AFTER_MS)}.
When the command of run ends, each process that it left running in its process group gets SIGTERM, and SIGKILL after ${formatDuration(KILL_AFTER_MS)}, before the slot is free.
Durations: 300ms, 90s, 20m, 2h.

Environment:
  ${DESKTOP_SLOT_ENV}     the holder's token; a ZotLit tool the command starts reuses the hold, inside its Lease
  ${DESKTOP_WAIT_ENV}     the Admission Deadline of an in-process holder (docs walks, host measurements, and Run Container memory admission)
  ${DESKTOP_DIR_ENV}      the state directory (now ${desktopStateDir()})
  ${MEMORY_GATE_ENV}=off  skip the Memory Gate
  ${DESKTOP_PAINT_ENV}=off  skip the Paint Check and the display assertion
  ${HOST_OBSIDIAN_ENV}=1  let an agent take the slot, for a problem that only the host app shows`;

function usage(message: string): never {
  console.error(`desktop-slot: ${message}`);
  process.exit(EXIT_USAGE);
}

function duration(text: string): number {
  try {
    return parseDuration(text);
  } catch (error) {
    return usage((error as Error).message);
  }
}

async function run(command: string[], wait?: string) {
  if (command.length === 0) usage("name the command after --.");
  await runHeld({
    command,
    slotName: DESKTOP_ADMISSION.slotName,
    acquire: (hold) =>
      acquireDesktopSlotOrExit({
        ...hold,
        manual: true,
        waitMs: wait === undefined ? undefined : duration(wait),
      }),
  });
}

async function status(json: boolean) {
  const now = Temporal.Now.instant().epochMilliseconds;
  const state = await readDesktopSlotStatus();
  if (json) {
    console.log(JSON.stringify(state, null, 2));
    return;
  }
  console.log(describeStatus(state, now));
}

const removed =
  removedLeaseFlag(hideBin(process.argv)) ??
  removedExtend(hideBin(process.argv));
if (removed) usage(removed);

await yargs(hideBin(process.argv))
  .scriptName("desktop-slot")
  .usage("pnpm desktop-slot <command>")
  .command(
    "run",
    `hold a Desktop Slot around a command, as a manual hold that yields with ${formatDuration(NOTICE_MS)} of notice when a run waits: run [--wait <dur>] -- <command...>`,
    (y) =>
      y
        .option("wait", {
          type: "string",
          describe: `the Admission Deadline (default ${formatDuration(ADMISSION_DEADLINE_MS)})`,
        })
        .option("exclusive", {
          type: "boolean",
          default: false,
          describe:
            "compatibility option; every Desktop Slot hold is exclusive",
        }),
    async (argv) => {
      const command = (argv["--"] as unknown[] | undefined) ?? [];
      await run(command.map(String), argv.wait);
    },
  )
  .command(
    "status",
    "show the Desktop Slot with its holder and worktree; for an automated holder its last progress, silence limit, and Lease end; for a manual hold whether it is on notice; then the Desktop Queue and the Memory Gate's last start",
    (y) =>
      y.option("json", {
        type: "boolean",
        default: false,
        describe: "print JSON",
      }),
    async (argv) => {
      await status(argv.json);
    },
  )
  .command(
    "evict <holder>",
    "end the holder named by its token or pid, as an overdue holder is evicted",
    (y) => y.positional("holder", { type: "string", demandOption: true }),
    async (argv) => {
      try {
        const owner = await evictDesktopSlot({ target: argv.holder });
        console.log(
          `Desktop Slot: evicted pid ${owner.pid} (${owner.command}).`,
        );
      } catch (error) {
        console.error((error as Error).message);
        process.exit(1);
      }
    },
  )
  .demandCommand(1)
  .parserConfiguration({ "populate--": true })
  .epilogue(epilogue)
  .strict()
  .version(false)
  .wrap(null)
  .fail((message, error) => {
    if (error != null) throw error;
    usage(message);
  })
  .parseAsync();
