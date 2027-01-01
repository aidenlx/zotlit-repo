import type { HoldEnd, HoldOutcome, SlotOwner } from "#desktop-slot";
import type { Device, DeviceWish } from "#device-slot";
import { appendFileSync, renameSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { formatDuration, lockSync } from "#desktop-slot";
import { isErrnoException } from "#errno";

export const HISTORY_FILE = "history.jsonl";
export const HISTORY_CAP_BYTES = 2 * 1024 * 1024;
const COMMAND_LIMIT = 160;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
export const SHORT_HOLD_MS = 3 * MINUTE;
export const LONG_WAIT_MS = 10 * MINUTE;

export interface DeviceRun {
  wish: { kind: DeviceWish["kind"]; platform: Device["platform"] };
  command: string;
  worktree: string;
  session?: string;
  /** The start of the first wait, also when the run waits again after a device that it could not reach. */
  queuedAt: string;
}

export interface QueuedRun extends DeviceRun {
  device: string;
}

export interface HoldLine extends QueuedRun {
  event: "hold";
  token: string;
  admittedAt: string;
  readyAt?: string;
  endedAt?: string;
  releasedAt: string;
  estimatedRelease?: true;
  outcome: HoldOutcome;
}

export type LeaveOutcome =
  | { kind: "deadline" }
  | { kind: "exit"; code: number }
  | { kind: "error" };

export interface LeftLine extends DeviceRun {
  event: "left";
  token: string;
  waitedFor: string[];
  leftAt: string;
  outcome: LeaveOutcome;
}

export type HistoryLine = HoldLine | LeftLine;

export function shortCommand(
  command: string,
  {
    worktree,
    names,
  }: { worktree: string; names: Iterable<readonly [string, string]> },
): string {
  let text = command
    .replaceAll(`${worktree}/`, "")
    .replace(/^\S*\//, "")
    .replaceAll(/\s+/g, " ");
  for (const [serial, name] of names) text = text.replaceAll(serial, name);
  return text.length > COMMAND_LIMIT
    ? `${text.slice(0, COMMAND_LIMIT - 1)}…`
    : text;
}

export function appendHistory(
  dir: string,
  line: HistoryLine,
  capBytes = HISTORY_CAP_BYTES,
): void {
  const path = join(dir, HISTORY_FILE);
  const full = () =>
    (statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= capBytes;
  if (full()) {
    using _lock = lockSync(`${path}.lock`);
    if (full()) renameSync(path, `${path}.1`);
  }
  appendFileSync(path, `${JSON.stringify(line)}\n`);
}

function recordOrWarn(dir: string, line: HistoryLine): void {
  try {
    appendHistory(dir, line);
  } catch (error) {
    console.error(
      `Device Slot: the history has no line of this run: ${(error as Error).message}.`,
    );
  }
}

export function recordHold(
  dir: string,
  { token, run, admittedAt, readyAt, ended }: SlotOwner,
  freed: HoldEnd,
): void {
  if (!run) return;
  recordOrWarn(dir, {
    event: "hold",
    token,
    ...run,
    admittedAt,
    readyAt,
    endedAt: ended?.at,
    releasedAt: freed.at,
    estimatedRelease: freed.estimated,
    outcome: ended?.outcome ?? freed.outcome,
  });
}

export function recordLeft(dir: string, line: Omit<LeftLine, "event">): void {
  recordOrWarn(dir, { event: "left", ...line });
}

export async function readHistory(dir: string): Promise<HistoryLine[]> {
  const path = join(dir, HISTORY_FILE);
  const texts = await Promise.all(
    [`${path}.1`, path].map((file) =>
      readFile(file, "utf8").catch((error: unknown) => {
        if (isErrnoException(error, "ENOENT")) return "";
        throw error;
      }),
    ),
  );
  return texts
    .join("")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as HistoryLine);
}

export interface DeviceSummary {
  device: string;
  holds: number;
  busyShare: number;
  prepShareOfHeld?: number;
  medianWaitMs?: number;
  p90WaitMs?: number;
  shortHolds: number;
  shortHoldsAfterLongWait: number;
  leftWithNoDevice: number;
}

export interface ClassSummary {
  platform: Device["platform"];
  runs: number;
  got: Record<string, number>;
  leftWithNoDevice: number;
  medianWaitMs?: number;
  namedDeviceMedianWaitMs?: number;
}

export interface HistoryReport {
  from: string;
  to: string;
  runs: HistoryLine[];
  devices: DeviceSummary[];
  classes: ClassSummary[];
}

export function reportHistory(
  lines: readonly HistoryLine[],
  {
    now,
    sinceMs,
    device,
  }: { now: number; sinceMs: number; device?: string | undefined },
): HistoryReport {
  const known = lines.map((line) =>
    ms(line.event === "hold" ? line.admittedAt : line.leftAt),
  );
  const from = Math.min(now, Math.max(now - sinceMs, Math.min(...known)));
  const runs = lines
    .filter((line) => endOf(line) >= from && isFor(line, device))
    .toSorted((a, b) => endOf(a) - endOf(b));
  const holds = runs.filter((line) => line.event === "hold");
  const left = runs.filter((line) => line.event === "left");
  const served = holds.filter(({ outcome }) => outcome.kind !== "unreachable");
  return {
    from: iso(from),
    to: iso(now),
    runs,
    devices: [...new Set(runs.flatMap(devicesOf))].toSorted().map((name) => {
      const own = served.filter((hold) => hold.device === name);
      const waits = own.map(waitOf);
      const started = own.filter(({ readyAt }) => readyAt !== undefined);
      const short = own.filter((hold) => heldOf(hold) < SHORT_HOLD_MS);
      const busy = sum(
        holds
          .filter((hold) => hold.device === name)
          .map(
            (hold) => ms(hold.releasedAt) - Math.max(from, ms(hold.admittedAt)),
          ),
      );
      return {
        device: name,
        holds: own.length,
        busyShare: now > from ? busy / (now - from) : 0,
        prepShareOfHeld:
          started.length > 0
            ? sum(started.map((hold) => prepOf(hold) ?? 0)) /
              sum(started.map(heldOf))
            : undefined,
        medianWaitMs: quantile(waits, 0.5),
        p90WaitMs: quantile(waits, 0.9),
        shortHolds: short.length,
        shortHoldsAfterLongWait: short.filter(
          (hold) => waitOf(hold) > LONG_WAIT_MS,
        ).length,
        leftWithNoDevice: left.filter(({ waitedFor }) =>
          waitedFor.includes(name),
        ).length,
      };
    }),
    classes: (["ios", "android"] as const).flatMap((platform) => {
      const wished = (kind: DeviceWish["kind"]) =>
        served.filter(
          ({ wish }) => wish.kind === kind && wish.platform === platform,
        );
      const got = wished("class");
      const leftClass = left.filter(
        ({ wish }) => wish.kind === "class" && wish.platform === platform,
      ).length;
      if (got.length + leftClass === 0) return [];
      return [
        {
          platform,
          runs: got.length + leftClass,
          got: Object.fromEntries(
            [...Map.groupBy(got, (hold) => hold.device)].map(([name, all]) => [
              name,
              all.length,
            ]),
          ),
          leftWithNoDevice: leftClass,
          medianWaitMs: quantile(got.map(waitOf), 0.5),
          namedDeviceMedianWaitMs: quantile(wished("exact").map(waitOf), 0.5),
        },
      ];
    }),
  };
}

export function describeHistory(
  { from, to, runs, devices, classes }: HistoryReport,
  timeZone: string,
): string {
  if (runs.length === 0)
    return "Device history: no run ended in this time. Only a run that started from a commit with the history has a line.";
  const clock = (at: string) =>
    Temporal.Instant.from(at)
      .toZonedDateTimeISO(timeZone)
      .toPlainDateTime()
      .toString({ smallestUnit: "second" })
      .replace("T", " ");
  const rows = runs.map((line) => {
    const hold = line.event === "hold" ? line : undefined;
    const of = devicesOf(line).join(" or ");
    const { wish, session } = line;
    return [
      `${hold?.estimatedRelease ? "~" : ""}${clock(iso(endOf(line))).slice("yyyy-".length)}`,
      wish.kind === "class" ? `${of} (--device ${wish.platform})` : of,
      `${basename(line.worktree)}${session ? ` ${session.slice(0, 8)}` : ""}`,
      span(waitOf(line)),
      span(hold && prepOf(hold)),
      span(hold && commandOf(hold)),
      span(hold && endStepOf(hold)),
      describeOutcome(line),
      line.command,
    ];
  });
  return [
    `Runs that ended from ${clock(from)} to ${clock(to)} (${timeZone}):`,
    ...table([
      [
        "ended",
        "device",
        "who",
        "wait",
        "prep",
        "command",
        "end",
        "outcome",
        "what",
      ],
      ...rows,
    ]),
    "",
    "Devices (a hold that still runs is not in the busy share):",
    ...devices.map(
      (each) =>
        `  ${each.device}: busy ${percent(each.busyShare)}; holds ${each.holds}; prep ${percent(each.prepShareOfHeld)} of the held time; wait median ${span(each.medianWaitMs)}, p90 ${span(each.p90WaitMs)}; holds under ${formatDuration(SHORT_HOLD_MS)} that waited more than ${formatDuration(LONG_WAIT_MS)}: ${each.shortHoldsAfterLongWait} of ${each.shortHolds}; runs that left with no device: ${each.leftWithNoDevice}`,
    ),
    ...(classes.length > 0 ? ["Runs for the first free device:"] : []),
    ...classes.map((each) => {
      const got = Object.entries(each.got)
        .map(([name, count]) => `${name} ${count}`)
        .join(", ");
      return `  --device ${each.platform}: runs ${each.runs}; got: ${got || "no device"}; left with no device: ${each.leftWithNoDevice}; wait median ${span(each.medianWaitMs)}, against ${span(each.namedDeviceMedianWaitMs)} for the runs that named one ${each.platform} device`;
    }),
  ].join("\n");
}

function isFor(line: HistoryLine, query: string | undefined): boolean {
  if (query === undefined || query === line.wish.platform) return true;
  return devicesOf(line).some((name) =>
    name.toLowerCase().includes(query.toLowerCase()),
  );
}

function devicesOf(line: HistoryLine): string[] {
  return line.event === "hold" ? [line.device] : line.waitedFor;
}

function describeOutcome({ event, outcome }: HistoryLine): string {
  const text = outcome.kind === "exit" ? `exit ${outcome.code}` : outcome.kind;
  return event === "left" ? `left: ${text}` : text;
}

function endOf(line: HistoryLine): number {
  return ms(line.event === "hold" ? line.releasedAt : line.leftAt);
}

function waitOf(line: HistoryLine): number {
  return (
    ms(line.event === "hold" ? line.admittedAt : line.leftAt) -
    ms(line.queuedAt)
  );
}

function heldOf({ admittedAt, releasedAt }: HoldLine): number {
  return ms(releasedAt) - ms(admittedAt);
}

function prepOf({ admittedAt, readyAt }: HoldLine): number | undefined {
  return readyAt === undefined ? undefined : ms(readyAt) - ms(admittedAt);
}

function commandOf({ readyAt, endedAt, releasedAt }: HoldLine) {
  return readyAt === undefined
    ? undefined
    : ms(endedAt ?? releasedAt) - ms(readyAt);
}

function endStepOf({ endedAt, releasedAt }: HoldLine): number | undefined {
  return endedAt === undefined ? undefined : ms(releasedAt) - ms(endedAt);
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function quantile(values: readonly number[], q: number): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = sorted[Math.floor(at)];
  const high = sorted[Math.ceil(at)];
  return low === undefined || high === undefined
    ? undefined
    : low + (high - low) * (at % 1);
}

function table(rows: readonly (readonly string[])[]): string[] {
  const widths = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => row[column]!.length)),
  );
  return rows.map((row) =>
    `  ${row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ")}`.trimEnd(),
  );
}

function span(milliseconds: number | undefined): string {
  if (milliseconds === undefined) return "-";
  const seconds = Math.round(milliseconds / SECOND);
  const two = (value: number) => String(value).padStart(2, "0");
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m${two(seconds % 60)}s`
    : `${Math.floor(minutes / 60)}h${two(minutes % 60)}m`;
}

function percent(share: number | undefined): string {
  return share === undefined ? "-" : `${Math.round(share * 100)}%`;
}

function ms(at: string): number {
  return Temporal.Instant.from(at).epochMilliseconds;
}

function iso(milliseconds: number): string {
  return Temporal.Instant.fromEpochMilliseconds(milliseconds).toString();
}
