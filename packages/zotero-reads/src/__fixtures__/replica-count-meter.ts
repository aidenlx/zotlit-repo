export const ZERO_COUNTERS = {
  compiled: 0,
  statements: 0,
  misses: 0,
  writes: 0,
  changes: 0,
};

export const ZERO_SIZES = {
  fileBytes: 0,
  logBytes: 0,
  peakFileBytes: 0,
  peakLogBytes: 0,
};

export const NO_CACHE = { pageSize: 0, cacheBytes: 0 };

export interface CountProbe {
  counters(): typeof ZERO_COUNTERS;
  storage(resetPeak: boolean): typeof ZERO_SIZES;
  cache(): typeof NO_CACHE;
  openFiles?(resetPeak: boolean): number;
}

export function cacheBytes(pageSize: number, cacheSize: number): number {
  return cacheSize < 0 ? -cacheSize * 1024 : cacheSize * pageSize;
}

export function operationMeter(probe: CountProbe) {
  let active = false;
  let start = ZERO_COUNTERS;
  let boundary = 0;
  let longestRun = 0;
  const yielded = () => {
    if (!active) return;
    const statements = probe.counters().statements;
    longestRun = Math.max(longestRun, statements - boundary);
    boundary = statements;
  };
  return {
    yielded,
    begin() {
      start = probe.counters();
      boundary = start.statements;
      longestRun = 0;
      probe.storage(true);
      probe.openFiles?.(true);
      active = true;
    },
    end() {
      yielded();
      active = false;
      const end = probe.counters();
      return {
        compiled: end.compiled - start.compiled,
        statements: end.statements - start.statements,
        misses: end.misses - start.misses,
        writes: end.writes - start.writes,
        changes: end.changes - start.changes,
        longestRun,
        ...probe.storage(false),
        ...probe.cache(),
        ...(probe.openFiles && { filesOpenAtOnce: probe.openFiles(false) }),
      };
    },
  };
}

export type OperationCounts = ReturnType<
  ReturnType<typeof operationMeter>["end"]
>;
