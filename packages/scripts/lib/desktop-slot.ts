import type { PaintHost } from "#desktop-paint";
import type { QueuedRun } from "#device-history";
import { Effect } from "effect";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import {
  admissionWaitMs,
  desktopStateDir,
  EXIT_ADMISSION_BLOCKED,
  lastGateStart,
  MEMORY_GATE_ADMITTED_ENV,
  memoryGateTicket,
} from "@zotlit/config/memory-gate";
import type { MemoryGateTry } from "@zotlit/config/memory-gate";
import { rerunAdvice } from "@zotlit/config/memory-host";
import { regex } from "@zotlit/config/regex";

import {
  holdDisplayAwake,
  paintAdmission,
  readDesktopPaint,
} from "#desktop-paint";
import { isErrnoException } from "#errno";
import { refuseAgentOnHost } from "#host-obsidian";

export { paintAfterFailure } from "#desktop-paint";
export {
  ADMISSION_DEADLINE_MS,
  DESKTOP_WAIT_ENV,
  EXIT_ADMISSION_BLOCKED,
  parseDuration,
} from "@zotlit/config/memory-gate";

export const DESKTOP_SLOT_ENV = "ZOTLIT_DESKTOP_SLOT";

export interface Admission {
  dir: () => string;
  tokenEnv: string;
  memoryGate: boolean;
  /** The CPU slots that a holder takes at the Memory Gate. Default 1. */
  gateWidth?: number;
  /** The state dir of the Memory Gate, when it is not the dir of the slot. The machine gate and the Memory Guard read only desktopStateDir(). */
  gateDir?: () => string;
  display: boolean;
  givesNoticeByDefault: boolean;
  slotName: string;
  queueName: string;
  onFree?: (owner: SlotOwner, freed: HoldEnd) => void;
}

export const EXIT_LEASE_ENDED = 76;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

export const SILENCE_LIMIT_MS = {
  e2e: 12 * MINUTE,
  docsWalk: 22 * MINUTE,
  measureQuery: 12 * MINUTE,
} as const;
export const DESKTOP_ADMISSION: Admission = {
  dir: desktopStateDir,
  tokenEnv: DESKTOP_SLOT_ENV,
  memoryGate: true,
  // One Vitest worker (the e2e and docs-walk configs set fileParallelism: false) and the one desktop app that it drives.
  gateWidth: 2,
  display: true,
  givesNoticeByDefault: true,
  slotName: "Desktop Slot",
  queueName: "Desktop Queue",
};

export const NOTICE_MS = 5 * MINUTE;
export const MAX_LEASE_MS = 2 * HOUR;
export const EVICTION_GRACE_MS = 2 * MINUTE;
export const KILL_AFTER_MS = 10 * SECOND;

const OWNER_FILE = "owner.json";
const QUEUE = "queue";
const QUEUE_SEQ = "queue.seq";
const ORPHAN_MS = 10 * SECOND;
const STALE_TAKEOVER_MS = 30 * SECOND;
const STALE_QUEUE_LOCK_MS = 10 * SECOND;
const OWNER_LOCK = "owner.lock";
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export function formatDuration(ms: number): string {
  if (ms >= 2 * HOUR && ms % HOUR === 0) return `${ms / HOUR} h`;
  if (ms % MINUTE === 0) return `${ms / MINUTE} min`;
  if (ms % SECOND === 0) return `${ms / SECOND} s`;
  return `${ms} ms`;
}

export function removedExtend(args: readonly string[]): string | undefined {
  if (args[0] !== "extend") return undefined;
  return `extend is gone: no Lease needs it. An automated holder renews its Lease on each sign of progress, and a manual hold has no end until a run waits for the slot. To give the slot back sooner, end the command, or run pnpm desktop-slot evict <token|pid>.`;
}

export function removedLeaseFlag(args: readonly string[]): string | undefined {
  const own = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  if (!own.some((arg) => arg === "--for" || arg.startsWith("--for="))) {
    return undefined;
  }
  return `--for is gone: a manual hold states no duration. It keeps its Desktop Slot until its command exits. When a run waits for the slot, the hold gets ${formatDuration(NOTICE_MS)} of notice and then ends with exit ${EXIT_LEASE_ENDED}. Run the command again without --for.`;
}

export function runExitCode(end: {
  code: number | null;
  signal: NodeJS.Signals | null;
}): number {
  return end.code ?? 128 + (end.signal ? constants.signals[end.signal] : 0);
}

interface ProcessInfo {
  start?: string;
  pgid?: number;
}

export interface SlotHost {
  pid: number;
  env: Record<string, string | undefined>;
  now: () => number;
  /** Ends with an error when the signal aborts. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  every: (ms: number, task: () => Promise<void>) => () => void;
  processInfo: (pid: number) => Promise<ProcessInfo>;
  alive: (target: number) => boolean;
  signal: (target: number, signal: NodeJS.Signals) => void;
  worktree: (cwd?: string) => Promise<string>;
  memoryGate: (options: {
    dir: string;
    width: number;
    deadline: number;
    log: (message: string) => void;
  }) => GateTicket;
  onExit: (release: (code: number) => void) => () => void;
  onSignal: (handler: (signal: NodeJS.Signals) => void) => () => void;
  exit: (code: number) => never;
}

export interface GateTicket {
  try: () => Promise<MemoryGateTry>;
  leave: () => void;
}

export interface QueueTicket {
  seq: number;
  token: string;
  pid: number;
  processStart?: string;
  command: string;
  worktree: string;
  enqueuedAt: string;
  deadline: string;
  exclusive?: boolean;
  atMemoryGate?: true;
  run?: QueuedRun;
}

export type HoldOutcome =
  | { kind: "exit"; code: number }
  | { kind: "lease-ended" }
  | { kind: "evicted" }
  | { kind: "released" }
  | { kind: "unreachable" }
  | { kind: "holder-gone" };

export interface HoldEnd {
  at: string;
  outcome: HoldOutcome;
  /** The holder was gone, so `at` is the last time that it was alive, to about one poll of its Lease. */
  estimated?: true;
}

export interface SlotOwner extends Omit<QueueTicket, "seq" | "atMemoryGate"> {
  slots: number[];
  admittedAt: string;
  leaseEndsAt?: string;
  silenceMs?: number;
  progress?: { at: string; what: string };
  notice?: HoldNotice;
  pgid?: number;
  pgidStart?: string;
  manual?: boolean;
  /** The latest end of a manual hold, whether or not a run waits. */
  capEndsAt?: string;
  readyAt?: string;
  ended?: HoldEnd;
}

interface HoldNotice {
  startedAt: string;
  endsAt: string;
  waiter: string;
}

export class DesktopSlotBlockedError extends Error {
  readonly exitCode = EXIT_ADMISSION_BLOCKED;
}

export class DesktopCannotPaintError extends DesktopSlotBlockedError {}

type HoldKind =
  | {
      silenceMs: number;
      manual?: false;
      insideOwnHold?: never;
    }
  | {
      manual: true;
      silenceMs?: never;
      insideOwnHold?: boolean;
      /** Ends the manual hold this long after its admission, also when no run waits. */
      capMs?: number;
    };

/** The waits of one run in the queues of several slots. The first claim wins, and each other wait then ends with no slot, no ticket and no admission of the Memory Gate. */
export interface SlotRace {
  /** Each ticket of the run has it, and so has the hold that it gets. */
  readonly token: string;
  readonly won: AbortController;
}

export type DesktopSlotOptions = HoldKind & {
  race?: SlotRace;
  run?: QueuedRun;
  admission?: Admission;
  dir?: string;
  cwd?: string;
  command?: string;
  worktree?: string;
  waitMs?: number;
  giveNotice?: boolean;
  pollMs?: number;
  whileWaiting?: () => Promise<void>;
  remindMs?: number;
  graceMs?: number;
  killAfterMs?: number;
  log?: (message: string) => void;
  host?: SlotHost;
  paintHost?: PaintHost;
  signals?: boolean;
  onLeaseEnd?: (owner: SlotOwner) => void;
};

export interface DesktopSlot extends Disposable {
  readonly dir: string;
  readonly owner: SlotOwner;
  readonly reused: boolean;
  release(): void;
  progress(what: string): void;
  commandStarts(): void;
  commandEnded(outcome: HoldOutcome): void;
}

export async function acquireDesktopSlot(
  options: DesktopSlotOptions,
): Promise<DesktopSlot> {
  const admission = options.admission ?? DESKTOP_ADMISSION;
  const { slotName, queueName } = admission;
  const dir = options.dir ?? admission.dir();
  const host = options.host ?? SLOT_HOST;
  const { now } = host;
  const log = options.log ?? ((message: string) => console.error(message));
  const pollMs = options.pollMs ?? 2000;
  const remindMs = options.remindMs ?? 5 * MINUTE;
  const graceMs = options.graceMs ?? EVICTION_GRACE_MS;
  const killAfterMs = options.killAfterMs ?? KILL_AFTER_MS;
  const silenceMs = options.manual
    ? undefined
    : Math.min(options.silenceMs, MAX_LEASE_MS);
  const capMs = options.manual ? options.capMs : undefined;
  const gateDir = admission.gateDir?.() ?? dir;
  const waitMs = options.waitMs ?? admissionWaitMs();
  const won = options.race?.won;
  const watch: LeaseWatch = {
    dir,
    host,
    pollMs,
    log,
    slotName,
    onEnd: options.onLeaseEnd ?? leaseEnded(log, slotName, host),
    onFree: admission.onFree,
  };

  const inherited = host.env[admission.tokenEnv];
  if (inherited) {
    const holder = await findLiveHolder(inherited, { dir, host });
    if (holder) {
      if (admission.display && !holder.exclusive) {
        throw new DesktopSlotBlockedError(
          `Desktop Slot: pid ${holder.pid} (${holder.command}) has a hold from the old Desktop Slot pool. End that command and start it again with the current pnpm desktop-slot run.`,
        );
      }
      return reusedSlot(watch, holder);
    }
  }

  if (admission.display) {
    const paint = paintAdmission(
      await readDesktopPaint(options.paintHost),
      options.manual ? "manual" : "automated",
    );
    if (paint?.outcome === "refuse") {
      throw new DesktopCannotPaintError(paint.message);
    }
    if (paint) log(paint.message);
  }

  await mkdir(join(dir, QUEUE), { recursive: true });
  const self = await host.processInfo(host.pid);
  const start = now();
  const deadline = start + waitMs;
  let ticket = await enqueue(dir, host, {
    token: options.race?.token ?? randomUUID(),
    pid: host.pid,
    processStart: self.start,
    command: options.command ?? process.argv.slice(1).join(" "),
    worktree: options.worktree ?? (await host.worktree(options.cwd)),
    enqueuedAt: isoOf(start),
    deadline: isoOf(deadline),
    ...(admission.display ? { exclusive: true } : {}),
    ...(options.run ? { run: options.run } : {}),
  });
  const { seq: _seq, ...record } = ticket;
  const dropTicket = () => rmSync(ticketPath(dir, ticket), { force: true });
  const offTicket = host.onExit(dropTicket);

  let reported: { key: string; at: number } | undefined;
  const evicting = new Map<string, { at: number; killed: boolean }>();
  const gate = admission.memoryGate
    ? host.memoryGate({
        dir: gateDir,
        width: admission.gateWidth ?? 1,
        deadline,
        log,
      })
    : undefined;
  let gatePlace: { refusal: string } | undefined;
  const holdGatePlace = (place: { refusal: string } | undefined) => {
    const changed = (gatePlace === undefined) !== (place === undefined);
    gatePlace = place;
    if (!changed) return;
    const { atMemoryGate: _was, ...rest } = ticket;
    ticket = place === undefined ? rest : { ...rest, atMemoryGate: true };
    writeTicketSync(dir, ticket);
  };
  const giveUpGatePlace = () => {
    if (gatePlace === undefined) return;
    gate?.leave();
    holdGatePlace(undefined);
  };
  let owner: SlotOwner | undefined;
  let gateAdmitted = false;
  try {
    for (;;) {
      won?.signal.throwIfAborted();
      const waiters = await liveTickets(dir, host, { self: ticket.token });
      const position = waiters.findIndex((each) => each.token === ticket.token);
      if (position === -1) {
        giveUpGatePlace();
        await mkdir(join(dir, QUEUE), { recursive: true });
        ticket = await enqueue(dir, host, record);
        log(
          `${slotName}: this waiter's ticket was removed; joining the back of the ${queueName}.`,
        );
        continue;
      }
      const slots = await readSlots(dir);
      const { holders } = slots;
      const turn =
        position === 0 ||
        waiters.slice(0, position).every((each) => each.atMemoryGate);
      const mayClaim = turn && slots.taken.size === 0;
      if (mayClaim) {
        const tried: MemoryGateTry = gate
          ? await gate.try()
          : { ownAdmission: false };
        if (tried.wait === undefined) {
          const admittedAt = now();
          const claim: Omit<SlotOwner, "slots"> = {
            ...record,
            admittedAt: isoOf(admittedAt),
            progress: { at: isoOf(admittedAt), what: "admitted" },
            ...(silenceMs === undefined
              ? { manual: true }
              : { silenceMs, leaseEndsAt: isoOf(admittedAt + silenceMs) }),
            ...(self.pgid === host.pid
              ? { pgid: self.pgid, pgidStart: self.start }
              : {}),
          };
          const claimed = await tryClaim(
            dir,
            capMs === undefined
              ? claim
              : { ...claim, ...capAt(claim.leaseEndsAt, admittedAt + capMs) },
            slots.taken,
          );
          if (claimed) {
            if (won?.signal.aborted) {
              releaseIfHeld(dir, claimed.token);
              won.signal.throwIfAborted();
            }
            won?.abort();
            owner = claimed;
            gateAdmitted = tried.ownAdmission;
            break;
          }
          gate?.leave();
          holdGatePlace(undefined);
          continue;
        }
        holdGatePlace({ refusal: tried.wait });
      } else {
        giveUpGatePlace();
      }
      if (position === 0 && slots.taken.size > 0) {
        const seen: SeenHolder[] = [];
        for (const holder of holders) {
          seen.push({ ...holder, alive: await isHolderAlive(holder, host) });
        }
        const orphans: OrphanSlot[] = [];
        for (const index of slots.orphans) {
          orphans.push({ index, age: await age(slotPath(dir, index), host) });
        }
        const plan = headPlan({
          holders: seen,
          orphans,
          evicting,
          now: now(),
          graceMs,
          killAfterMs,
          insideOwnHold: options.insideOwnHold ?? false,
          giveNotice: options.giveNotice ?? admission.givesNoticeByDefault,
          worktree: record.worktree,
        });
        for (const holder of plan.takeOver) {
          log(
            `${slotName}: pid ${holder.pid} (${holder.command}) is gone; taking over ${holder.slots.map((index) => slotPath(dir, index)).join(", ")}.`,
          );
          await endOrphanGroup(holder, {
            host,
            ownPgid: self.pgid,
            killAfterMs,
            log,
          });
          await takeOver(dir, host, { seen: holder, onFree: admission.onFree });
        }
        for (const { holder, signal } of plan.evict) {
          if (signal === "SIGTERM") {
            log(
              `${slotName}: the Lease of pid ${holder.pid} (${holder.command}) ended at ${holder.leaseEndsAt}, and the holder is still running ${formatDuration(graceMs)} later; evicting pid ${holder.pid}.`,
            );
            recordEnd(
              { dir, host, log, slotName },
              { token: holder.token, outcome: { kind: "evicted" } },
            );
          }
          await signalHolder(holder, signal, { host, ownPgid: self.pgid });
          evicting.set(holder.token, {
            at: evicting.get(holder.token)?.at ?? now(),
            killed: signal === "SIGKILL",
          });
        }
        for (const index of plan.clear) {
          await takeOverSlot(dir, host, { index });
        }
        if (plan.takeOver.length > 0 || plan.clear.length > 0) continue;
        const own = plan.refuse;
        if (own) {
          throw new DesktopSlotBlockedError(
            `${slotName}: the manual hold of pid ${own.pid} (${own.command}) in this worktree has the ${slotName}, so ${record.command} would wait behind it. Run the command inside that hold: prefix it with ${admission.tokenEnv}=${own.token}.`,
          );
        }
        let noticed = false;
        for (const holder of plan.notify) {
          const notice: HoldNotice = {
            startedAt: isoOf(now()),
            endsAt: isoOf(now() + NOTICE_MS),
            waiter: `pid ${record.pid} (${record.command}) in ${record.worktree}`,
          };
          const given = updateOwnerSync(dir, holder.token, (current) =>
            current.notice
              ? undefined
              : {
                  ...current,
                  notice,
                  leaseEndsAt: isoOf(
                    Math.min(
                      epochOf(notice.endsAt),
                      epochOf(current.capEndsAt),
                    ),
                  ),
                },
          );
          if (given?.leaseEndsAt) {
            noticed = true;
            log(
              `${slotName}: gave the manual hold of pid ${holder.pid} (${holder.command}) ${formatDuration(roundToSecond(epochOf(given.leaseEndsAt) - now()))} of notice; it ends at ${given.leaseEndsAt}, and then this run can take its slot.`,
            );
          }
        }
        if (noticed) continue;
      }
      if (now() >= deadline) {
        throw new DesktopSlotBlockedError(
          blockedMessage({
            admission,
            waitMs,
            deadline,
            holders,
            ahead: waiters.slice(0, position),
            gate: gatePlace?.refusal,
            now: now(),
          }),
        );
      }
      const key = `${holders.map((holder) => holder.token).join()}:${position}:${gatePlace === undefined ? "" : "gate"}`;
      if (reported?.key !== key || now() - reported.at >= remindMs) {
        log(
          waitingMessage({
            admission,
            position,
            waiters,
            holders,
            deadline,
            gate: gatePlace?.refusal,
            now: now(),
          }),
        );
        reported = { key, at: now() };
      }
      await options.whileWaiting?.();
      await host.sleep(Math.min(pollMs, deadline - now()), won?.signal);
    }
  } finally {
    if (!owner) gate?.leave();
    dropTicket();
    offTicket();
  }

  return heldSlot(watch, owner, {
    signals: options.signals ?? true,
    gateAdmitted,
    tokenEnv: admission.tokenEnv,
    display: admission.display,
    paintHost: options.paintHost,
  });
}

export async function findLiveHolder(
  token: string,
  options: { dir: string; host?: SlotHost },
): Promise<SlotOwner | undefined> {
  const host = options.host ?? SLOT_HOST;
  const holder = await findHolder(options.dir, token);
  return holder &&
    host.now() < epochOf(holder.leaseEndsAt) &&
    (await isHolderAlive(holder, host))
    ? holder
    : undefined;
}

export async function acquireDesktopSlotOrExit(
  options: DesktopSlotOptions,
): Promise<DesktopSlot> {
  refuseAgentOnHost(options.command ?? "This command", options.host);
  try {
    return await acquireDesktopSlot(options);
  } catch (error) {
    if (!(error instanceof DesktopSlotBlockedError)) throw error;
    console.error(error.message);
    return (options.host ?? SLOT_HOST).exit(EXIT_ADMISSION_BLOCKED);
  }
}

export type HolderStatus = SlotOwner & {
  kind: "automated" | "manual";
  alive: boolean;
  overdue: boolean;
};

export interface DesktopSlotStatus {
  slots: { index: number; holder?: HolderStatus }[];
  holders: HolderStatus[];
  waiters: QueueTicket[];
  lastGateStart?: string;
}

export async function readDesktopSlotStatus(
  options: { admission?: Admission; dir?: string; host?: SlotHost } = {},
): Promise<DesktopSlotStatus> {
  const admission = options.admission ?? DESKTOP_ADMISSION;
  const dir = options.dir ?? admission.dir();
  const host = options.host ?? SLOT_HOST;
  const { holders: owners, taken } = await readSlots(dir);
  const holders: HolderStatus[] = [];
  for (const owner of owners) {
    holders.push({
      ...owner,
      kind: owner.manual ? "manual" : "automated",
      alive: await isHolderAlive(owner, host),
      overdue: host.now() > epochOf(owner.leaseEndsAt),
    });
  }
  const count = Math.max(1, ...[...taken].map((index) => index + 1));
  return {
    slots: Array.from({ length: count }, (_, index) => ({
      index,
      holder: holders.find((holder) => holder.slots.includes(index)),
    })),
    holders,
    waiters: await liveTickets(dir, host, { reap: false }),
    lastGateStart: lastGateStart(admission.gateDir?.() ?? dir)?.toString(),
  };
}

export function describeStatus(status: DesktopSlotStatus, now: number): string {
  return [
    ...status.slots.map(
      ({ index, holder }) =>
        `Slot ${index + 1}: ${holder ? `${describeHolder(holder, now)}${holder.alive ? "" : " (process gone)"}` : "free"}`,
    ),
    status.waiters.length > 0
      ? `Desktop Queue:\n${describeWaiters(status.waiters)}`
      : "Desktop Queue: empty.",
    `Memory Gate: last admitted start ${status.lastGateStart ?? "none recorded"}.`,
  ].join("\n");
}

export async function evictDesktopSlot(options: {
  target: string;
  admission?: Admission;
  dir?: string;
  killAfterMs?: number;
  log?: (message: string) => void;
  host?: SlotHost;
  /** Runs after the holder is gone and before its slot is free. */
  beforeFree?: (owner: SlotOwner) => Promise<void>;
}): Promise<SlotOwner> {
  const admission = options.admission ?? DESKTOP_ADMISSION;
  const { slotName } = admission;
  const host = options.host ?? SLOT_HOST;
  const dir = options.dir ?? admission.dir();
  const log = options.log ?? ((message: string) => console.error(message));
  const killAfterMs = options.killAfterMs ?? KILL_AFTER_MS;
  const { holders } = await readSlots(dir);
  const owner = holders.find(
    (holder) =>
      holder.token === options.target || String(holder.pid) === options.target,
  );
  if (!owner) {
    throw new Error(
      `${slotName}: ${options.target} names no holder${holders.length > 0 ? ` (${holders.map((holder) => `pid ${holder.pid}, token ${holder.token}`).join("; ")})` : "; the slot is free"}.`,
    );
  }
  const self = await host.processInfo(host.pid);
  const holds = async () =>
    Boolean(await findHolder(dir, owner.token)) &&
    (await isHolderAlive(owner, host));
  const currentHolder = async () =>
    (await findHolder(dir, owner.token)) ?? owner;
  log(`${slotName}: evicting ${describeHolder(owner, host.now())}.`);
  for (const [signal, waitMs] of [
    ["SIGTERM", killAfterMs],
    ["SIGKILL", 5 * SECOND],
  ] as const) {
    if (!(await holds())) break;
    recordEnd(
      { dir, host, log, slotName },
      { token: owner.token, outcome: { kind: "evicted" } },
    );
    await signalHolder(await currentHolder(), signal, {
      host,
      ownPgid: self.pgid,
    });
    const until = host.now() + waitMs;
    while (host.now() < until && (await holds())) await host.sleep(100);
  }
  await endOrphanGroup(await currentHolder(), {
    host,
    ownPgid: self.pgid,
    killAfterMs,
    log,
  });
  await options.beforeFree?.(owner);
  await takeOver(dir, host, { seen: owner, onFree: admission.onFree });
  return owner;
}

export async function recordDesktopSlotGroup(
  token: string,
  pgid: number,
  options: { dir?: string; host?: SlotHost } = {},
): Promise<void> {
  const host = options.host ?? SLOT_HOST;
  const { start } = await host.processInfo(pgid);
  updateOwnerSync(options.dir ?? desktopStateDir(), token, (owner) => ({
    ...owner,
    pgid,
    ...(start === undefined ? {} : { pgidStart: start }),
  }));
}

export function describeHolder(owner: SlotOwner, now: number): string {
  const overdue = now > epochOf(owner.leaseEndsAt) ? " (overdue)" : "";
  const exclusive = owner.exclusive ? ", an Exclusive Hold" : "";
  const progress = owner.progress
    ? `last progress ${owner.progress.at} (${owner.progress.what})`
    : "no progress yet";
  const lease = owner.manual
    ? owner.notice
      ? `manual hold, ${progress}, on notice for ${owner.notice.waiter}: ends ${owner.leaseEndsAt}${overdue}`
      : `manual hold, ${progress}, ${owner.capEndsAt ? `ends with its command, at ${owner.capEndsAt} at the latest` : "yields when a run waits"}`
    : `automated, ${progress}, silence limit ${formatDuration(owner.silenceMs ?? 0)}, Lease ends ${owner.leaseEndsAt ?? "after admission"}${overdue}`;
  return `pid ${owner.pid} (${owner.command}) in ${owner.worktree}${exclusive}, admitted ${owner.admittedAt}, ${lease}`;
}

export function describeLeaseEnd(owner: SlotOwner, now: number): string {
  if (owner.manual && now >= epochOf(owner.capEndsAt)) {
    return `the manual hold reached its cap of ${formatDuration(epochOf(owner.capEndsAt) - epochOf(owner.admittedAt))} at ${owner.capEndsAt}, counted from admission at ${owner.admittedAt}`;
  }
  if (owner.manual) {
    return `the notice for ${owner.notice?.waiter ?? "a waiter"} ended at ${owner.leaseEndsAt}`;
  }
  const admittedAt = epochOf(owner.admittedAt);
  if (now >= admittedAt + MAX_LEASE_MS) {
    return `the run reached the cap of ${formatDuration(MAX_LEASE_MS)} on total time, counted from admission at ${owner.admittedAt}`;
  }
  const last = owner.progress ? epochOf(owner.progress.at) : admittedAt;
  return `the run made no progress for ${formatDuration(roundToSecond(now - last))}, longer than its silence limit of ${formatDuration(owner.silenceMs ?? 0)}; the last progress was ${owner.progress ? `"${owner.progress.what}" at ${owner.progress.at}` : `admission at ${owner.admittedAt}`}`;
}

function roundToSecond(ms: number): number {
  return Math.max(0, Math.round(ms / SECOND) * SECOND);
}

export function renewLease(
  owner: SlotOwner,
  what: string,
  at: number,
): SlotOwner {
  return {
    ...owner,
    progress: { at: isoOf(at), what },
    ...(owner.manual || owner.silenceMs === undefined
      ? {}
      : {
          leaseEndsAt: isoOf(
            Math.min(
              at + owner.silenceMs,
              epochOf(owner.admittedAt) + MAX_LEASE_MS,
            ),
          ),
        }),
  };
}

function capAt(
  leaseEndsAt: string | undefined,
  cap: number,
): Partial<SlotOwner> {
  return {
    capEndsAt: isoOf(cap),
    leaseEndsAt: isoOf(Math.min(cap, epochOf(leaseEndsAt))),
  };
}

export function leaseVerdict(
  owner: SlotOwner,
  now: number,
): "holds" | "yields" | "ends" {
  if (now >= epochOf(owner.capEndsAt)) return "ends";
  if (now < epochOf(owner.leaseEndsAt)) return "holds";
  return owner.notice ? "yields" : "ends";
}

type SeenHolder = SlotOwner & { alive: boolean };

interface OrphanSlot {
  index: number;
  age: number;
}

interface Eviction {
  at: number;
  killed: boolean;
}

export interface HeadPlan {
  takeOver: SlotOwner[];
  evict: { holder: SlotOwner; signal: "SIGTERM" | "SIGKILL" }[];
  clear: number[];
  refuse?: SlotOwner;
  notify: SlotOwner[];
}

export function headPlan(seen: {
  holders: readonly SeenHolder[];
  orphans: readonly OrphanSlot[];
  evicting: ReadonlyMap<string, Eviction>;
  now: number;
  graceMs: number;
  killAfterMs: number;
  insideOwnHold: boolean;
  giveNotice: boolean;
  worktree: string;
}): HeadPlan {
  const alive = seen.holders.filter((holder) => holder.alive);
  const plan: HeadPlan = {
    takeOver: seen.holders.filter((holder) => !holder.alive),
    evict: [],
    clear: seen.orphans
      .filter((orphan) => orphan.age > ORPHAN_MS)
      .map((orphan) => orphan.index),
    notify: [],
  };
  for (const holder of alive) {
    if (seen.now <= epochOf(holder.leaseEndsAt) + seen.graceMs) continue;
    const signalled = seen.evicting.get(holder.token);
    if (!signalled) {
      plan.evict.push({ holder, signal: "SIGTERM" });
    } else if (
      !signalled.killed &&
      seen.now - signalled.at >= seen.killAfterMs
    ) {
      plan.evict.push({ holder, signal: "SIGKILL" });
    }
  }
  if (plan.takeOver.length > 0 || plan.clear.length > 0) return plan;
  const own = alive[0];
  if (
    seen.insideOwnHold &&
    own &&
    alive.every((holder) => holder.manual && holder.worktree === seen.worktree)
  ) {
    return { ...plan, refuse: own };
  }
  return {
    ...plan,
    notify: seen.giveNotice
      ? alive.filter((holder) => holder.manual && !holder.notice)
      : [],
  };
}

export function reportDesktopProgress(
  what: string,
  options: { dir?: string; host?: SlotHost; tokenEnv?: string } = {},
): void {
  const host = options.host ?? SLOT_HOST;
  const token = host.env[options.tokenEnv ?? DESKTOP_SLOT_ENV];
  if (!token) return;
  updateOwnerSync(options.dir ?? desktopStateDir(), token, (owner) =>
    renewLease(owner, what, host.now()),
  );
}

export function throttledProgress(
  progress: (what: string) => void,
  intervalMs = 5 * SECOND,
): (what: string) => void {
  let last = Number.NEGATIVE_INFINITY;
  return (what) => {
    const at = epochMs();
    if (at - last < intervalMs) return;
    last = at;
    progress(what);
  };
}

function describeHolders(holders: readonly SlotOwner[], now: number): string {
  return holders
    .map((holder) => `  - ${describeHolder(holder, now)}`)
    .join("\n");
}

function heldBy(
  holders: readonly SlotOwner[],
  now: number,
): string | undefined {
  return holders.length > 0
    ? `slots held by:\n${describeHolders(holders, now)}`
    : undefined;
}

export function describeWaiter(ticket: QueueTicket): string {
  return `pid ${ticket.pid} (${ticket.command}) in ${ticket.worktree}${ticket.exclusive ? ", for an Exclusive Hold" : ""}${ticket.atMemoryGate ? ", at the Memory Gate" : ""}, waiting since ${ticket.enqueuedAt}, deadline ${ticket.deadline}`;
}

export function describeWaiters(waiters: readonly QueueTicket[]): string {
  return waiters
    .map((ticket, index) => `  ${index + 1}. ${describeWaiter(ticket)}`)
    .join("\n");
}

function waitingMessage({
  admission,
  position,
  waiters,
  holders,
  deadline,
  gate,
  now,
}: {
  admission: Admission;
  position: number;
  waiters: readonly QueueTicket[];
  holders: readonly SlotOwner[];
  deadline: number;
  gate?: string;
  now: number;
}): string {
  const place = `position ${position + 1} of ${waiters.length} in the ${admission.queueName}`;
  if (gate !== undefined)
    return `${admission.slotName}: waiting for the Memory Gate at ${place}, Admission Deadline ${isoOf(deadline)}; the slot is free, and the gate is closed: ${gate}. This run claims the slot only when the gate lets it in.`;
  const held =
    heldBy(holders, now) ?? "the slot is free for the head of the queue.";
  return `${admission.slotName}: waiting at ${place}, Admission Deadline ${isoOf(deadline)}; ${held}`;
}

function blockedMessage({
  admission: { slotName, queueName, gateWidth },
  waitMs,
  deadline,
  holders,
  ahead,
  gate,
  now,
}: {
  admission: Admission;
  waitMs: number;
  deadline: number;
  holders: readonly SlotOwner[];
  ahead: readonly QueueTicket[];
  gate?: string;
  now: number;
}): string {
  const named = holders
    .map((holder) => `pid ${holder.pid} (${holder.command})`)
    .join(", ");
  if (gate !== undefined && holders.length === 0)
    return [
      `${slotName}: not admitted within ${formatDuration(waitMs)} (Admission Deadline ${isoOf(deadline)}); the slot was free, but the Memory Gate stayed closed: ${gate}.`,
      ahead.length > 0
        ? `Ahead in the ${queueName}, waiting for the Memory Gate too:\n${describeWaiters(ahead)}`
        : `No one was ahead in the ${queueName}.`,
      `Report this as blocked by the Memory Gate, not as a test failure. ${rerunAdvice(gateWidth ?? 1)} Exit ${EXIT_ADMISSION_BLOCKED}.`,
    ].join("\n");
  const by =
    heldBy(holders, now) ?? "the slot changed hands as the deadline passed.";
  return [
    `${slotName}: not admitted within ${formatDuration(waitMs)} (Admission Deadline ${isoOf(deadline)}); ${by}`,
    ahead.length > 0
      ? `Ahead in the ${queueName}:\n${describeWaiters(ahead)}`
      : `No one was ahead in the ${queueName}.`,
    `Report this as blocked by the ${slotName}${named ? `, held by ${named}` : ""}, not as a test failure. Exit ${EXIT_ADMISSION_BLOCKED}.`,
  ].join("\n");
}

function epochMs(): number {
  return Temporal.Now.instant().epochMilliseconds;
}

function isoOf(epochMilliseconds: number): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMilliseconds).toString();
}

function epochOf(iso: string | undefined): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  try {
    return Temporal.Instant.from(iso).epochMilliseconds;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function slotPath(dir: string, index: number): string {
  return join(dir, `slot-${index}`);
}

function ownerPath(dir: string, index: number): string {
  return join(slotPath(dir, index), OWNER_FILE);
}

function slotIndices(names: readonly string[]): number[] {
  return names
    .filter((name) => name.startsWith("slot-"))
    .map((name) => Number(name.slice("slot-".length)))
    .filter((index) => Number.isInteger(index) && index >= 0)
    .toSorted((a, b) => a - b);
}

async function gitToplevel(cwd: string): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd },
    );
    return stdout.trim();
  } catch {
    return cwd;
  }
}

function ticketPath(dir: string, ticket: QueueTicket): string {
  return join(
    dir,
    QUEUE,
    `${String(ticket.seq).padStart(12, "0")}-${ticket.token}.json`,
  );
}

function writeTicketSync(dir: string, ticket: QueueTicket): void {
  const path = ticketPath(dir, ticket);
  const draft = `${path}.${randomUUID()}.draft`;
  writeFileSync(draft, JSON.stringify(ticket));
  renameSync(draft, path);
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const draft = `${path}.${randomUUID()}.draft`;
  await writeFile(draft, text);
  await rename(draft, path);
}

async function enqueue(
  dir: string,
  host: SlotHost,
  record: Omit<QueueTicket, "seq">,
): Promise<QueueTicket> {
  using _mutex = await mutex(join(dir, `${QUEUE}.lock`), host);
  const seqPath = join(dir, QUEUE_SEQ);
  const stored = Number(await readFile(seqPath, "utf8").catch(() => "0"));
  const last = Number.isNaN(stored) ? 0 : stored;
  const ticket = { ...record, seq: last + 1 };
  await writeAtomic(seqPath, String(ticket.seq));
  writeTicketSync(dir, ticket);
  return ticket;
}

async function mutex(
  path: string,
  host: SlotHost,
  { staleMs = STALE_QUEUE_LOCK_MS, pollMs = 5 } = {},
): Promise<Disposable> {
  const tokenPath = join(path, "token");
  const token = randomUUID();
  for (;;) {
    try {
      await mkdir(path);
      await writeFile(tokenPath, token);
      return {
        [Symbol.dispose]: () => {
          try {
            if (readFileSync(tokenPath, "utf8") !== token) return;
          } catch {
            return;
          }
          rmSync(path, { recursive: true, force: true });
        },
      };
    } catch (error) {
      if (!isErrnoException(error, "EEXIST")) throw error;
      if ((await age(path, host)) > staleMs) {
        await rm(path, { recursive: true, force: true });
      }
      await host.sleep(pollMs);
    }
  }
}

export async function holdDesktopMutex(
  name: string,
  options: { dir?: string; staleMs?: number; host?: SlotHost } = {},
): Promise<Disposable> {
  const dir = options.dir ?? desktopStateDir();
  await mkdir(dir, { recursive: true });
  return await mutex(join(dir, name), options.host ?? SLOT_HOST, {
    staleMs: options.staleMs ?? 30 * SECOND,
    pollMs: 20,
  });
}

async function liveTickets(
  dir: string,
  host: SlotHost,
  { self, reap = true }: { self?: string; reap?: boolean } = {},
): Promise<QueueTicket[]> {
  const names = await readdir(join(dir, QUEUE)).catch(() => []);
  const tickets: QueueTicket[] = [];
  for (const name of names.filter((each) => each.endsWith(".json"))) {
    const path = join(dir, QUEUE, name);
    const ticket = parseRecord<QueueTicket>(
      await readFile(path, "utf8").catch(() => ""),
    );
    if (!ticket) continue;
    if (ticket.token !== self && !(await isHolderAlive(ticket, host))) {
      if (reap) await rm(path, { force: true });
      continue;
    }
    tickets.push(ticket);
  }
  return tickets.toSorted((a, b) => a.seq - b.seq);
}

async function tryClaim(
  dir: string,
  owner: Omit<SlotOwner, "slots">,
  taken: ReadonlySet<number>,
): Promise<SlotOwner | undefined> {
  if (taken.size > 0) return undefined;
  try {
    await mkdir(slotPath(dir, 0));
  } catch (error) {
    if (isErrnoException(error, "EEXIST")) return undefined;
    throw error;
  }
  const claimed = { ...owner, slots: [0] };
  await writeOwner(dir, claimed);
  return claimed;
}

async function writeOwner(dir: string, owner: SlotOwner): Promise<void> {
  for (const index of owner.slots) {
    await writeAtomic(ownerPath(dir, index), JSON.stringify(owner));
  }
}

function updateOwnerSync(
  dir: string,
  token: string,
  update: (owner: SlotOwner) => SlotOwner | undefined,
): SlotOwner | undefined {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  using _lock = lockSync(join(dir, OWNER_LOCK));
  const slots = slotIndices(names).filter(
    (index) => readOwnerSync(dir, index)?.token === token,
  );
  const current =
    slots[0] === undefined ? undefined : readOwnerSync(dir, slots[0]);
  if (!current) return undefined;
  const next = update({ ...current, slots });
  if (!next) return undefined;
  let written = false;
  for (const index of slots) {
    if (readOwnerSync(dir, index)?.token !== token) continue;
    const path = ownerPath(dir, index);
    const draft = `${path}.${randomUUID()}.draft`;
    try {
      writeFileSync(draft, JSON.stringify(next));
      renameSync(draft, path);
      written = true;
    } catch (error) {
      rmSync(draft, { force: true });
      if (!isErrnoException(error, "ENOENT")) throw error;
    }
  }
  return written ? next : undefined;
}

export function lockSync(path: string): Disposable {
  for (;;) {
    try {
      mkdirSync(path);
      return {
        [Symbol.dispose]: () => {
          rmSync(path, { recursive: true, force: true });
        },
      };
    } catch (error) {
      if (!isErrnoException(error, "EEXIST")) throw error;
      const changed = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
      if (changed !== undefined && epochMs() - changed > STALE_QUEUE_LOCK_MS)
        rmSync(path, { recursive: true, force: true });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

function parseRecord<T extends { token: string; pid: number }>(
  text: string,
): T | undefined {
  try {
    const record = JSON.parse(text) as Partial<T>;
    if (typeof record.token !== "string" || typeof record.pid !== "number") {
      return undefined;
    }
    return record as T;
  } catch {
    return undefined;
  }
}

interface SlotState {
  holders: SlotOwner[];
  orphans: number[];
  taken: Set<number>;
}

async function readSlots(dir: string): Promise<SlotState> {
  const names = await readdir(dir).catch(() => []);
  const byToken = new Map<string, SlotOwner>();
  const orphans: number[] = [];
  const taken = new Set<number>();
  for (const index of slotIndices(names)) {
    taken.add(index);
    const owner = parseRecord<SlotOwner>(
      await readFile(ownerPath(dir, index), "utf8").catch(() => ""),
    );
    if (!owner) {
      orphans.push(index);
      continue;
    }
    const known = byToken.get(owner.token);
    if (known) known.slots.push(index);
    else byToken.set(owner.token, { ...owner, slots: [index] });
  }
  return { holders: [...byToken.values()], orphans, taken };
}

async function findHolder(
  dir: string,
  token: string,
): Promise<SlotOwner | undefined> {
  return (await readSlots(dir)).holders.find(
    (holder) => holder.token === token,
  );
}

function readOwnerSync(dir: string, index: number): SlotOwner | undefined {
  try {
    return parseRecord<SlotOwner>(readFileSync(ownerPath(dir, index), "utf8"));
  } catch {
    return undefined;
  }
}

async function age(path: string, host: SlotHost): Promise<number> {
  try {
    return host.now() - (await stat(path)).mtimeMs;
  } catch {
    return 0;
  }
}

const PS_LINE = regex("^\\s*(?<pgid>\\d+)\\s+(?<start>.+?)\\s*$");

async function processInfo(pid: number): Promise<ProcessInfo> {
  try {
    const { stdout } = await promisify(execFile)(
      "ps",
      ["-o", "pgid=", "-o", "lstart=", "-p", String(pid)],
      { env: { ...process.env, LC_ALL: "C" } },
    );
    const match = PS_LINE.exec(stdout);
    return match
      ? { pgid: Number(match.groups.pgid), start: match.groups.start }
      : {};
  } catch {
    return {};
  }
}

export interface ProcessRecord {
  pid: number;
  processStart?: string;
}

export const SLOT_HOST: SlotHost = {
  pid: process.pid,
  env: process.env,
  now: epochMs,
  sleep: (ms, signal) => delay(ms, undefined, { signal }),
  every: (ms, task) => {
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void task().finally(() => {
        busy = false;
      });
    }, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
  processInfo,
  alive: (target) => {
    try {
      process.kill(target, 0);
      return true;
    } catch (error) {
      return isErrnoException(error, "EPERM");
    }
  },
  signal: (target, signal) => {
    process.kill(target, signal);
  },
  worktree: (cwd = process.cwd()) => gitToplevel(cwd),
  memoryGate: (options) => {
    const ticket = memoryGateTicket(options);
    return {
      try: () => Effect.runPromise(ticket.tryOnce()),
      leave: ticket.leave,
    };
  },
  onExit: (release) => {
    process.on("exit", release);
    return () => process.off("exit", release);
  },
  onSignal: (handler) => {
    const listener = (signal: NodeJS.Signals) => {
      handler(signal);
      if (process.listenerCount(signal) === 0) {
        process.kill(process.pid, signal);
      }
    };
    for (const signal of SIGNALS) process.on(signal, listener);
    return () => {
      for (const signal of SIGNALS) process.off(signal, listener);
    };
  },
  exit: (code) => process.exit(code),
};

export async function processRecord(
  of?: number,
  host: SlotHost = SLOT_HOST,
): Promise<ProcessRecord> {
  const pid = of ?? host.pid;
  const { start } = await host.processInfo(pid);
  return start === undefined ? { pid } : { pid, processStart: start };
}

export async function isHolderAlive(
  record: ProcessRecord,
  host: SlotHost = SLOT_HOST,
): Promise<boolean> {
  if (!Number.isInteger(record.pid) || record.pid <= 0) return false;
  if (!host.alive(record.pid)) return false;
  if (record.processStart === undefined) return true;
  const { start } = await host.processInfo(record.pid);
  return start === undefined || start === record.processStart;
}

async function signalHolder(
  holder: SlotOwner,
  signal: NodeJS.Signals,
  { host, ownPgid }: { host: SlotHost; ownPgid: number | undefined },
): Promise<void> {
  if (holder.pid === host.pid || !(await isHolderAlive(holder, host))) return;
  const targets =
    holder.pgid !== undefined && holder.pgid !== ownPgid
      ? [-holder.pgid, holder.pid]
      : [holder.pid];
  for (const target of targets) {
    try {
      host.signal(target, signal);
    } catch {
      // Gone already.
    }
  }
}

async function endOrphanGroup(
  holder: SlotOwner,
  {
    host,
    ownPgid,
    killAfterMs,
    log,
  }: {
    host: SlotHost;
    ownPgid: number | undefined;
    killAfterMs: number;
    log: (message: string) => void;
  },
): Promise<void> {
  const { pgid, pgidStart } = holder;
  if (pgid === undefined || pgidStart === undefined || pgid === ownPgid) return;
  const { start } = await host.processInfo(pgid);
  if (start === undefined || start !== pgidStart) return;
  log(
    `Desktop Slot: the process group ${pgid} of pid ${holder.pid} (${holder.command}) is still running; ending it.`,
  );
  for (const [signal, waitMs] of [
    ["SIGTERM", killAfterMs],
    ["SIGKILL", 0],
  ] as const) {
    if (!host.alive(-pgid)) return;
    try {
      host.signal(-pgid, signal);
    } catch {
      return;
    }
    const until = host.now() + waitMs;
    while (host.now() < until && host.alive(-pgid)) await host.sleep(100);
  }
}

async function takeOver(
  dir: string,
  host: SlotHost,
  { seen, onFree }: { seen: SlotOwner; onFree: Admission["onFree"] },
): Promise<void> {
  for (const index of seen.slots) {
    await takeOverSlot(dir, host, { index, token: seen.token, onFree });
  }
}

async function takeOverSlot(
  dir: string,
  host: SlotHost,
  {
    index,
    token,
    onFree,
  }: { index: number; token?: string; onFree?: Admission["onFree"] },
): Promise<void> {
  const path = slotPath(dir, index);
  const lock = `${path}.takeover`;
  try {
    await mkdir(lock);
  } catch (error) {
    if (!isErrnoException(error, "EEXIST")) throw error;
    if ((await age(lock, host)) > STALE_TAKEOVER_MS) {
      await rm(lock, { recursive: true, force: true });
    }
    return;
  }
  try {
    const current = parseRecord<SlotOwner>(
      await readFile(ownerPath(dir, index), "utf8").catch(() => ""),
    );
    const unchanged = token
      ? current?.token === token
      : !current && (await age(path, host)) > ORPHAN_MS;
    if (!unchanged) return;
    if (current && onFree) {
      const { mtimeMs } = await stat(ownerPath(dir, index));
      onFree(current, {
        at: isoOf(Math.round(mtimeMs)),
        outcome: { kind: "holder-gone" },
        estimated: true,
      });
    }
    await rm(path, { recursive: true, force: true });
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

function releaseIfHeld(
  dir: string,
  token: string,
  beforeFree?: (owner: SlotOwner) => void,
): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const index of slotIndices(names)) {
    const owner = readOwnerSync(dir, index);
    if (owner?.token === token) {
      beforeFree?.(owner);
      rmSync(slotPath(dir, index), { recursive: true, force: true });
    }
  }
}

interface LeaseWatch {
  dir: string;
  host: SlotHost;
  pollMs: number;
  log: (message: string) => void;
  slotName: string;
  onEnd: (owner: SlotOwner) => void;
  onFree: Admission["onFree"];
}

function watchLease(
  { dir, host, pollMs, log, slotName, onEnd, onFree }: LeaseWatch,
  owner: SlotOwner,
  { reused }: { reused: boolean },
): () => void {
  let announced: string | undefined;
  const stop = host.every(pollMs, async () => {
    const current = readOwnerSync(dir, owner.slots[0]!);
    if (current?.token !== owner.token) return stop();
    if (onFree && !reused) {
      const seconds = host.now() / 1000;
      utimesSync(ownerPath(dir, owner.slots[0]!), seconds, seconds);
    }
    if (current.manual && reused) return;
    const { notice, leaseEndsAt } = current;
    if (notice && leaseEndsAt && announced !== notice.endsAt) {
      announced = notice.endsAt;
      log(
        `${slotName}: ${notice.waiter} waits for a slot. This manual hold ends at ${leaseEndsAt}, in ${formatDuration(roundToSecond(epochOf(leaseEndsAt) - host.now()))}; save your work. It then ends its command's process group with exit ${EXIT_LEASE_ENDED}.`,
      );
    }
    const verdict = leaseVerdict(current, host.now());
    if (verdict === "holds") return;
    if (
      verdict === "yields" &&
      (await liveTickets(dir, host, { reap: false })).length === 0
    ) {
      const { notice: _gone, leaseEndsAt: _end, ...rest } = current;
      if (
        updateOwnerSync(dir, owner.token, () => ({
          ...rest,
          ...(rest.capEndsAt ? { leaseEndsAt: rest.capEndsAt } : {}),
        }))
      ) {
        announced = undefined;
        log(
          `${slotName}: no run waits any more, so this manual hold goes on; it yields again when a run waits.`,
        );
      }
      return;
    }
    stop();
    onEnd(current);
  });
  return stop;
}

function leaseEnded(
  log: (message: string) => void,
  slotName: string,
  host: SlotHost,
) {
  return (owner: SlotOwner) => {
    log(
      `${slotName}: the Lease of pid ${owner.pid} (${owner.command}) ended: ${describeLeaseEnd(owner, host.now())}. Ending this run with exit ${EXIT_LEASE_ENDED}.`,
    );
    host.exit(EXIT_LEASE_ENDED);
  };
}

function reusedSlot(watch: LeaseWatch, owner: SlotOwner): DesktopSlot {
  const stop = watchLease(watch, owner, { reused: true });
  return {
    dir: watch.dir,
    owner,
    reused: true,
    release: stop,
    progress: (what) => {
      renew(watch, owner.token, what);
    },
    commandStarts: () => undefined,
    commandEnded: () => undefined,
    [Symbol.dispose]: stop,
  };
}

function heldSlot(
  watch: LeaseWatch,
  owner: SlotOwner,
  {
    signals,
    gateAdmitted,
    tokenEnv,
    display,
    paintHost,
  }: {
    signals: boolean;
    gateAdmitted: boolean;
    tokenEnv: string;
    display: boolean;
    paintHost?: PaintHost;
  },
): DesktopSlot {
  const { dir, host } = watch;
  let released = false;
  const stopLease = watchLease(watch, owner, { reused: false });
  const awake = display ? holdDisplayAwake(paintHost) : undefined;
  const release = () => free({ kind: "released" });
  function free(outcome: HoldOutcome) {
    if (released) return;
    released = true;
    stopLease();
    awake?.release();
    offExit();
    offSignal?.();
    if (host.env[tokenEnv] === owner.token) delete host.env[tokenEnv];
    if (gateAdmitted) delete host.env[MEMORY_GATE_ADMITTED_ENV];
    releaseIfHeld(dir, owner.token, (held) =>
      watch.onFree?.(held, { at: isoOf(host.now()), outcome }),
    );
  }
  const offExit = host.onExit((code) => free({ kind: "exit", code }));
  const offSignal = signals
    ? host.onSignal((signal) =>
        free({ kind: "exit", code: runExitCode({ code: null, signal }) }),
      )
    : undefined;
  host.env[tokenEnv] = owner.token;
  if (gateAdmitted) host.env[MEMORY_GATE_ADMITTED_ENV] = "1";
  return {
    dir,
    owner,
    reused: false,
    release,
    progress: (what) => {
      if (!released) renew(watch, owner.token, what);
    },
    commandStarts: () => {
      recordStep(watch, owner.token, (held) => ({
        ...held,
        readyAt: isoOf(host.now()),
      }));
    },
    commandEnded: (outcome) => {
      recordEnd(watch, { token: owner.token, outcome });
    },
    [Symbol.dispose]: release,
  };
}

function renew(watch: LeaseWatch, token: string, what: string): void {
  updateOwnerSync(watch.dir, token, (owner) =>
    renewLease(owner, what, watch.host.now()),
  );
}

type StepLog = Pick<LeaseWatch, "dir" | "host" | "log" | "slotName">;

function recordStep(
  { dir, log, slotName }: StepLog,
  token: string,
  update: (owner: SlotOwner) => SlotOwner | undefined,
): void {
  try {
    updateOwnerSync(dir, token, update);
  } catch (error) {
    log(
      `${slotName}: the slot has no record of a step of this hold: ${(error as Error).message}.`,
    );
  }
}

function recordEnd(
  to: StepLog,
  { token, outcome }: { token: string; outcome: HoldOutcome },
): void {
  recordStep(to, token, (owner) =>
    owner.ended
      ? undefined
      : { ...owner, ended: { at: isoOf(to.host.now()), outcome } },
  );
}
