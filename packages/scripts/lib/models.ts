import { readFile } from "node:fs/promises";

export interface ManifestRow {
  readonly config: string;
  readonly model: string;
  readonly view: string;
  readonly role: string;
  readonly expected: "holds" | readonly string[];
}

export interface Verdict {
  readonly broken: readonly string[];
  readonly unchecked: readonly string[];
  readonly held: boolean;
}

export interface CoveredFile {
  readonly path: string;
  readonly machine?: string;
  readonly blob: string;
}

export interface ModelCoverage {
  readonly baseline: string;
  readonly files: readonly CoveredFile[];
}

export type CoverageRecord = Readonly<Record<string, ModelCoverage>>;

export interface FileNow {
  readonly blob: string | undefined;
  readonly text: string | undefined;
}

const NEG_CONTROL = "neg control";

const cellsOf = (line: string) =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());

export function parseManifest(text: string): ManifestRow[] {
  const rows: ManifestRow[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const [config, model, view, role, expected] = cellsOf(line);
    if (
      config === undefined ||
      model === undefined ||
      view === undefined ||
      role === undefined ||
      expected === undefined ||
      config === "Config" ||
      /^-+$/.test(config)
    )
      continue;
    rows.push({
      config,
      model,
      view,
      role,
      expected:
        expected === "holds"
          ? "holds"
          : expected
              .replace(/^breaks\s+/, "")
              .split(/,\s*/)
              .filter(Boolean),
    });
  }
  return rows;
}

export function readVerdict(report: string): Verdict {
  const broken = [...report.matchAll(/^## (\S+) breaks$/gm)].map(
    (match) => match[1]!,
  );
  const unchecked = (/^## Rules not checked\n(.*)$/m.exec(report)?.[1] ?? "")
    .split(/,\s*/)
    .filter(Boolean);
  return { broken, unchecked, held: /^## Rules that hold$/m.test(report) };
}

export function describeVerdict(verdict: Verdict): string {
  return verdict.broken.length === 0
    ? "holds"
    : `breaks ${verdict.broken.join(", ")}`;
}

export function judge(row: ManifestRow, verdict: Verdict): string | undefined {
  const want = row.expected === "holds" ? [] : row.expected;
  const same =
    want.length === verdict.broken.length &&
    want.every((rule) => verdict.broken.includes(rule));
  if (!same)
    return `${row.config}: the manifest expects ${row.expected === "holds" ? "holds" : `breaks ${want.join(", ")}`}, the run ${describeVerdict(verdict)}`;
  if (row.expected === "holds" && verdict.unchecked.length > 0)
    return `${row.config}: holds, but these rules were not checked: ${verdict.unchecked.join(", ")}`;
  if (row.expected === "holds" && !verdict.held)
    return `${row.config}: the report names no rule that holds`;
  return undefined;
}

const CFG_KEYWORDS = new Set([
  "CONSTANT",
  "CONSTANTS",
  "INIT",
  "NEXT",
  "SPECIFICATION",
  "INVARIANT",
  "INVARIANTS",
  "PROPERTY",
  "PROPERTIES",
  "CONSTRAINT",
  "CONSTRAINTS",
  "ACTION_CONSTRAINT",
  "ACTION_CONSTRAINTS",
  "SYMMETRY",
  "VIEW",
  "ALIAS",
  "POSTCONDITION",
  "CHECK_DEADLOCK",
]);
const RULE_KEYWORDS = new Set([
  "INVARIANT",
  "INVARIANTS",
  "PROPERTY",
  "PROPERTIES",
]);

export function configRules(cfg: string): string[] {
  const rules: string[] = [];
  let inList = false;
  for (const word of cfg.split(/\s+/).filter(Boolean)) {
    if (CFG_KEYWORDS.has(word)) inList = RULE_KEYWORDS.has(word);
    else if (inList) rules.push(word);
  }
  return rules;
}

export function uncontrolledRules(
  rows: readonly ManifestRow[],
  rulesByConfig: ReadonlyMap<string, readonly string[]>,
): Map<string, string[]> {
  const missing = new Map<string, string[]>();
  for (const model of new Set(rows.map((row) => row.model))) {
    const ofModel = rows.filter((row) => row.model === model);
    const rules = new Set(
      ofModel.flatMap((row) => rulesByConfig.get(row.config) ?? []),
    );
    const controlled = new Set(
      ofModel
        .filter((row) => row.role === NEG_CONTROL && row.expected !== "holds")
        .flatMap((row) => (row.expected === "holds" ? [] : row.expected)),
    );
    const without = [...rules].filter((rule) => !controlled.has(rule));
    if (without.length > 0) missing.set(model, without);
  }
  return missing;
}

export function controlsOf(
  rows: readonly ManifestRow[],
  model: string,
  rule: string,
): string[] {
  return rows
    .filter(
      (row) =>
        row.model === model &&
        row.role === NEG_CONTROL &&
        row.expected !== "holds" &&
        row.expected.includes(rule),
    )
    .map((row) => row.config);
}

export function driftOf(
  coverage: ModelCoverage,
  now: (path: string) => FileNow,
): string[] {
  const since = coverage.baseline.slice(0, 9);
  const drift: string[] = [];
  for (const file of coverage.files) {
    const current = now(file.path);
    if (current.blob === undefined || current.text === undefined) {
      drift.push(`${file.path} is gone since ${since}`);
      continue;
    }
    if (
      file.machine !== undefined &&
      !current.text.includes(`name: "${file.machine}"`)
    )
      drift.push(
        `${file.path} no longer defines the machine "${file.machine}"`,
      );
    if (current.blob !== file.blob)
      drift.push(`${file.path} changed since ${since}`);
  }
  return drift;
}

export async function readCoverage(path: string): Promise<CoverageRecord> {
  return JSON.parse(await readFile(path, "utf8")) as CoverageRecord;
}
