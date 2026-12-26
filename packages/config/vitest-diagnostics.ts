import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { Reporter, TestModule, Vitest } from "vitest/node";

export const TEST_TZ_ENV = "ZOTLIT_TEST_TZ";
export const DEFAULT_TEST_TZ = "America/St_Johns";
export const TEST_LEAKS_ENV = "ZOTLIT_TEST_LEAKS";
export const TEST_DIAGNOSTICS_DIR_ENV = "ZOTLIT_TEST_DIAGNOSTICS_DIR";

const LISTED = 5;
const SLOW_FILE_MS = 5_000;

interface SlowTest {
  readonly file: string;
  readonly test: string;
  readonly ms: number;
}

interface SlowFile {
  readonly file: string;
  readonly ms: number;
  readonly importMs: number;
}

interface FlakyTest {
  readonly file: string;
  readonly test: string;
  readonly retries: number;
}

interface Leak {
  readonly file: string;
  readonly type: string;
  readonly count: number;
}

interface TestDiagnostics {
  readonly run: string;
  readonly timeZone: string;
  readonly slowTests: readonly SlowTest[];
  readonly slowFiles: readonly SlowFile[];
  readonly flaky: readonly FlakyTest[];
  readonly leaks: readonly Leak[] | null;
}

interface LeakRecord {
  readonly filename: string;
  readonly type: string;
}

interface DiagnosticsInput {
  readonly run: string;
  readonly timeZone: string;
  readonly root: string;
  readonly modules: readonly TestModule[];
  readonly leakRecords: Iterable<LeakRecord> | null;
}

function collectDiagnostics({
  run,
  timeZone,
  root,
  modules,
  leakRecords,
}: DiagnosticsInput): TestDiagnostics {
  const slowTests: SlowTest[] = [];
  const flaky: FlakyTest[] = [];
  const slowFiles: SlowFile[] = [];
  for (const module of modules) {
    const file = relative(root, module.moduleId);
    const diagnostic = module.diagnostic();
    const ms = Math.round(diagnostic.duration + diagnostic.collectDuration);
    if (ms >= SLOW_FILE_MS) {
      slowFiles.push({
        file,
        ms,
        importMs: Math.round(diagnostic.collectDuration),
      });
    }
    for (const test of module.children.allTests()) {
      const result = test.diagnostic();
      if (!result) continue;
      if (result.slow) {
        slowTests.push({
          file,
          test: test.fullName,
          ms: Math.round(result.duration),
        });
      }
      if (result.flaky) {
        flaky.push({ file, test: test.fullName, retries: result.retryCount });
      }
    }
  }
  return {
    run,
    timeZone,
    slowTests: slowTests.sort((a, b) => b.ms - a.ms),
    slowFiles: slowFiles.sort((a, b) => b.ms - a.ms),
    flaky,
    leaks: leakRecords && countLeaks(root, leakRecords),
  };
}

function countLeaks(root: string, records: Iterable<LeakRecord>): Leak[] {
  const counts = new Map<string, Leak>();
  for (const { filename, type } of records) {
    const file = relative(root, filename);
    const key = `${file}\0${type}`;
    const count = (counts.get(key)?.count ?? 0) + 1;
    counts.set(key, { file, type, count });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}

function formatDiagnostics(diagnostics: TestDiagnostics): string[] {
  const { slowTests, slowFiles, flaky } = diagnostics;
  const leaks = diagnostics.leaks?.filter((l) => l.type !== "PROMISE");
  const lines = [
    ...flaky.map(
      (t) => `  flaky  passed on try ${t.retries + 1}  ${t.file} > ${t.test}`,
    ),
    ...(leaks ?? [])
      .slice(0, LISTED)
      .map((l) => `  leak   ${l.type} x${l.count}  ${l.file}`),
    ...slowFiles
      .slice(0, LISTED)
      .map((f) => `  file   ${f.ms} ms, import ${f.importMs} ms  ${f.file}`),
    ...slowTests
      .slice(0, LISTED)
      .map((t) => `  slow   ${t.ms} ms  ${t.file} > ${t.test}`),
  ];
  if (lines.length === 0 && !leaks) return [];
  const counts = [
    `flaky ${flaky.length}`,
    ...(leaks
      ? [
          `files with an open resource ${new Set(leaks.map((l) => l.file)).size}`,
        ]
      : []),
    `slow files ${slowFiles.length}`,
    `slow tests ${slowTests.length}`,
  ].join(", ");
  return [
    `Test diagnostics of ${diagnostics.run} in ${diagnostics.timeZone} (${TEST_TZ_ENV}): ${counts}`,
    ...lines,
    ...(leaks
      ? [
          `  ${TEST_LEAKS_ENV}=1 makes tests several times slower and can time out a CPU-heavy test. Run a file that timed out again without it.`,
        ]
      : [
          `  ${TEST_LEAKS_ENV}=1 also lists the files that leave a timer, handle or port open.`,
        ]),
    ...(lines.length > 0 ? ["  Act on an entry that your change added."] : []),
  ];
}

/** Prints the flaky, slow and leaking tests of a run. */
export default class DiagnosticsReporter implements Reporter {
  #vitest: Vitest | undefined;

  onInit(vitest: Vitest): void {
    this.#vitest = vitest;
  }

  onTestRunEnd(modules: readonly TestModule[]): void {
    const vitest = this.#vitest;
    if (!vitest) return;
    const root = vitest.config.root;
    const diagnostics = collectDiagnostics({
      run: basename(root),
      timeZone:
        vitest.config.env.TZ ??
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      root,
      modules,
      leakRecords: vitest.config.detectAsyncLeaks ? vitest.state.leakSet : null,
    });
    const lines = formatDiagnostics(diagnostics);
    if (lines.length > 0) vitest.logger.log(`\n${lines.join("\n")}`);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary && lines.length > 0) {
      appendFileSync(summary, `\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
    }
    const dir = process.env[TEST_DIAGNOSTICS_DIR_ENV];
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${diagnostics.run}-${process.pid}.json`),
        `${JSON.stringify(diagnostics, null, 2)}\n`,
      );
    }
  }
}
