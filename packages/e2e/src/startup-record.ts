export const STARTUP_MODES = ["daily", "update", "reload"] as const;
export type StartupMode = (typeof STARTUP_MODES)[number];

export interface PluginStartup {
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly runs: readonly number[];
}

export interface ModeStartup {
  readonly plugin: PluginStartup;
  readonly onloadToUsable?: PluginStartup;
  readonly layoutToSnapshot?: PluginStartup;
  readonly layoutToCallbacksDone?: PluginStartup;
  readonly snapshotCapped: number;
}

export type StartupSummary = Record<
  string,
  Partial<Record<StartupMode, ModeStartup>>
>;

export const STARTUP_BUDGETS = [
  { name: "startupDailyMs", mode: "daily", metric: "plugin" },
  { name: "startupUpdateMs", mode: "update", metric: "plugin" },
  { name: "onloadToUsableDailyMs", mode: "daily", metric: "onloadToUsable" },
] as const satisfies readonly {
  readonly name: string;
  readonly mode: StartupMode;
  readonly metric: "plugin" | "onloadToUsable";
}[];
export type StartupBudget = (typeof STARTUP_BUDGETS)[number];
export type StartupBudgetName = StartupBudget["name"];

export type StartupBudgets = Record<
  string,
  Partial<Record<StartupBudgetName, number | undefined>>
>;

export const BUSY_LOAD_LIMIT = 6;

export function busyReason(
  loadAverage: number,
  limit = BUSY_LOAD_LIMIT,
): string | undefined {
  if (loadAverage < limit) return undefined;
  return `the 1-minute load average is ${loadAverage.toFixed(1)}, at or above ${limit}. The measured Obsidian runs on this Mac, so its times would include the other work. Nothing was measured: run again at a load under ${limit}.`;
}

export function pluginStartupMs(
  devStartupJson: string,
  ids: readonly string[],
): Record<string, number> {
  const { durations } = JSON.parse(devStartupJson) as {
    durations?: Record<string, number>;
  };
  return Object.fromEntries(
    ids.map((id) => {
      const ms = durations?.[`communityPlugins.${id}`];
      if (typeof ms !== "number") {
        throw new Error(
          `dev:startup reports no communityPlugins.${id}: the plugin did not load`,
        );
      }
      return [id, ms];
    }),
  );
}

export function summarize(runs: readonly number[]): PluginStartup {
  const sorted = runs.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  const median =
    sorted.length % 2 !== 0
      ? sorted[Math.floor(middle)]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return {
    median: Math.round(median * 10) / 10,
    min: sorted[0]!,
    max: sorted.at(-1)!,
    runs,
  };
}

const METRIC_TEXT = {
  plugin: "communityPlugins",
  onloadToUsable: "onload to usable",
} as const satisfies Record<StartupBudget["metric"], string>;

const formatStartup = ({ median, min, max }: PluginStartup): string =>
  `median ${median} ms (${min}-${max})`;

export function startupCheck(
  summary: StartupSummary,
  budgets: StartupBudgets,
): { lines: string[]; failures: string[] } {
  const lines: string[] = [];
  const failures: string[] = [];
  for (const [id, modes] of Object.entries(summary)) {
    for (const mode of STARTUP_MODES) {
      const measured = modes[mode];
      if (!measured) continue;
      const usable = measured.onloadToUsable
        ? `, onload to usable ${formatStartup(measured.onloadToUsable)}`
        : "";
      const snapshot = measured.layoutToSnapshot
        ? `, layout ready to snapshot gone ${measured.layoutToSnapshot.median} ms`
        : "";
      lines.push(
        `${id} ${mode}: ${formatStartup(measured.plugin)}${usable}${snapshot}`,
      );
    }
    for (const { name, mode, metric } of STARTUP_BUDGETS) {
      const budget = budgets[id]?.[name];
      const measured = modes[mode]?.[metric];
      const what = `${id} ${mode} ${METRIC_TEXT[metric]}`;
      if (budget === undefined) {
        if (measured) lines.push(`${what}: no ${name}`);
        continue;
      }
      if (!measured) {
        failures.push(`${what}: no measurement to compare with ${budget} ms`);
        continue;
      }
      lines.push(`${what}: median ${measured.median} ms, ${name} ${budget} ms`);
      if (measured.median > budget) {
        failures.push(
          `${what}: median ${measured.median} ms is above its budget of ${budget} ms by ${Math.round((measured.median - budget) * 10) / 10} ms`,
        );
      }
    }
  }
  return { lines, failures };
}

export type StartupVerdict =
  | { readonly usable: false; readonly reason: string }
  | {
      readonly usable: true;
      readonly lines: readonly string[];
      readonly failures: readonly string[];
    };

export function startupVerdict(
  summary: StartupSummary,
  {
    budgets,
    check,
    endLoad,
    maxLoad = BUSY_LOAD_LIMIT,
  }: {
    budgets: StartupBudgets;
    check: boolean;
    endLoad: number;
    maxLoad?: number;
  },
): StartupVerdict {
  if (endLoad >= maxLoad) {
    return {
      usable: false,
      reason: `not usable: the 1-minute load average is ${endLoad.toFixed(1)} at the end, at or above ${maxLoad}, so the start-up times include the other work. This is not a pass or a fail; run again at a load under ${maxLoad}.`,
    };
  }
  if (check && maxLoad > BUSY_LOAD_LIMIT) {
    return {
      usable: false,
      reason: `not usable: --max-load ${maxLoad} is above ${BUSY_LOAD_LIMIT}, so the start-up times can include other work. This is not a pass or a fail; run again without --max-load at a load under ${BUSY_LOAD_LIMIT}.`,
    };
  }
  return { usable: true, ...startupCheck(summary, budgets) };
}
