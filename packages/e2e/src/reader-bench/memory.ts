import { regex } from "@zotlit/config/regex";

import { median } from "./recording.ts";

export interface MemorySample {
  readonly at: number;
  readonly role: "page" | "helper";
  readonly pid: number;
  readonly megabytes: number;
}

export const epochMs = (): number => Temporal.Now.instant().epochMilliseconds;

const MEGABYTE = 2 ** 20;
const WINDOW_MS = 4000;
const IOS_ROLES: Record<string, MemorySample["role"]> = {
  "com.apple.WebKit.WebContent": "page",
  "com.apple.WebKit.GPU": "helper",
};
const ANDROID_LINE = regex(
  "^(?<pid>\\d+) (?<name>\\S+).*TOTAL PSS:\\s+(?<pss>\\d+).*TOTAL SWAP PSS:\\s+(?<swap>\\d+)",
);

export function parseIosSample(at: number, line: string): MemorySample | null {
  let process: { name?: string; pid?: number; physFootprint?: number };
  try {
    process = JSON.parse(line) as typeof process;
  } catch {
    return null;
  }
  const role = IOS_ROLES[process.name ?? ""];
  if (
    !role ||
    process.pid === undefined ||
    typeof process.physFootprint !== "number"
  )
    return null;
  return {
    at,
    role,
    pid: process.pid,
    megabytes: process.physFootprint / MEGABYTE,
  };
}

export function parseAndroidSample(
  at: number,
  line: string,
): MemorySample | null {
  const found = ANDROID_LINE.exec(line)?.groups;
  if (!found) return null;
  return {
    at,
    role: found.name.startsWith("md.obsidian") ? "helper" : "page",
    pid: Number(found.pid),
    megabytes: (Number(found.pss) + Number(found.swap)) / 1024,
  };
}

/** The process of the role with the most memory: a device can hold an idle one of another page. */
export function footprintAt(
  samples: readonly MemorySample[],
  role: MemorySample["role"],
  at: number,
): number | null {
  const near = samples.filter(
    (sample) =>
      sample.role === role && sample.at <= at && sample.at > at - WINDOW_MS,
  );
  const medians = [...Map.groupBy(near, ({ pid }) => pid).values()].map(
    (group) => median(group.map(({ megabytes }) => megabytes)),
  );
  return medians.length === 0 ? null : Math.max(...medians);
}

export function memorySamples(
  samples: readonly MemorySample[],
  points: Record<"Open" | "Zoomed" | "Rested", number>,
  from: number,
): Record<string, number> {
  const kept = samples.filter(({ at }) => at >= from);
  const values: Record<string, number> = {};
  for (const role of ["page", "helper"] as const) {
    for (const [point, at] of Object.entries(points)) {
      const value = footprintAt(kept, role, at);
      if (value !== null) values[role + point] = value;
    }
    const all = kept.filter((sample) => sample.role === role);
    if (all.length > 0)
      values[`${role}Peak`] = Math.max(
        ...all.map(({ megabytes }) => megabytes),
      );
  }
  return values;
}

export const newProcesses = (samples: readonly MemorySample[]): number =>
  Math.max(
    0,
    new Set(
      samples.filter(({ role }) => role === "helper").map(({ pid }) => pid),
    ).size - 1,
  );
