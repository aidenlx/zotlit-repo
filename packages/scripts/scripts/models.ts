#!/usr/bin/env node
import type { CoverageRecord, ManifestRow, Verdict } from "#models";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import {
  configRules,
  controlsOf,
  describeVerdict,
  driftOf,
  judge,
  parseManifest,
  readCoverage,
  readVerdict,
  uncontrolledRules,
} from "#models";

const run = promisify(execFile);
const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { keep: { type: "string" } },
});
const [command, ...names] = positionals;

const modelDirs = () =>
  git(
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ":(glob)**/models/MANIFEST.md",
  )
    .split("\n")
    .filter(Boolean)
    .map((path) => join(root, dirname(path)));

const manifestOf = async (dir: string) =>
  parseManifest(await readFile(join(dir, "MANIFEST.md"), "utf8"));

const wanted = (model: string) => names.length === 0 || names.includes(model);

function zotlitHome(): string {
  const primary = dirname(
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
  );
  const candidates = [
    process.env.ZOTLIT_HOME,
    join(root, "..", "zotlit-home"),
    join(primary, "..", "zotlit-home"),
  ].filter((path): path is string => path !== undefined && path !== "");
  const home = candidates.find((path) =>
    existsSync(join(path, "tools", "statechart")),
  );
  if (home === undefined)
    throw new Error(
      `The statechart tool of zotlit-home is not at ${candidates.join(" or ")}. Set ZOTLIT_HOME to the zotlit-home checkout.`,
    );
  return resolve(home);
}

async function pool<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lanes = Array.from(
    { length: Math.min(availableParallelism(), items.length) },
    async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!);
      }
    },
  );
  await Promise.all(lanes);
  return results;
}

interface RunResult {
  readonly row: ManifestRow;
  readonly verdict?: Verdict;
  readonly states: string;
  readonly problem?: string;
}

interface RunPlace {
  readonly home: string;
  readonly dir: string;
  readonly outRoot: string;
}

async function runRow(
  { home, dir, outRoot }: RunPlace,
  row: ManifestRow,
): Promise<RunResult> {
  const out = join(outRoot, row.config);
  const args = [
    "-C",
    home,
    "run",
    "--quiet",
    "statechart",
    "--",
    join(dir, `${row.model}.tla`),
    "--config",
    join(dir, `${row.config}.cfg`),
    ...(row.view === "" ? [] : ["--view", join(dir, row.view)]),
    "--out",
    out,
  ];
  const result = await run("mise", args, { maxBuffer: 1 << 26 }).then(
    () => ({ code: 0, output: "" }),
    (error: { code?: number; stdout?: string; stderr?: string }) => ({
      code: error.code ?? -1,
      output: `${error.stdout ?? ""}${error.stderr ?? ""}`,
    }),
  );
  const report = join(out, "report.md");
  if (result.code > 1 || !existsSync(report))
    return {
      row,
      states: "-",
      problem: `${row.config}: the tool exited ${result.code}: ${result.output.trim().split("\n").slice(-3).join(" ")}`,
    };
  const text = await readFile(report, "utf8");
  const verdict = readVerdict(text);
  const tlc = existsSync(join(out, "tlc.out"))
    ? await readFile(join(out, "tlc.out"), "utf8")
    : "";
  const found = [
    ...tlc.matchAll(/(\d+) distinct states found, (\d+) states left on queue/g),
  ].pop();
  const states =
    /TLC reached ([\d,]+) states/.exec(text)?.[1] ??
    (found === undefined
      ? "?"
      : `${found[1]}${found[2] === "0" ? "" : " (stopped at the first break)"}`);
  const problem =
    judge(row, verdict) ??
    (row.role === "chart" && !existsSync(join(out, "chart.mmd"))
      ? `${row.config}: the chart run drew no chart.mmd`
      : undefined);
  return { row, verdict, states, problem };
}

async function check(): Promise<string[]> {
  const home = zotlitHome();
  const outRoot =
    values.keep === undefined
      ? await mkdtemp(join(tmpdir(), "zotlit-models-"))
      : resolve(values.keep);
  await mkdir(outRoot, { recursive: true });
  const problems: string[] = [];
  for (const dir of modelDirs()) {
    const rows = (await manifestOf(dir)).filter((row) => wanted(row.model));
    if (rows.length === 0) continue;
    const configs = (await readdir(dir))
      .filter((name) => name.endsWith(".cfg"))
      .map((name) => name.slice(0, -4));
    const models = new Set(rows.map((row) => row.model));
    for (const config of configs) {
      const row = rows.find((candidate) => candidate.config === config);
      if (row === undefined && names.length === 0)
        problems.push(`${config}: the .cfg has no manifest row`);
    }
    for (const row of rows)
      if (!configs.includes(row.config))
        problems.push(`${row.config}: the manifest row has no .cfg`);
    const runnable = rows.filter((row) => configs.includes(row.config));
    const results = await pool(runnable, (row) =>
      runRow({ home, dir, outRoot }, row),
    );
    console.log(
      `\n${dir.slice(root.length + 1)}\n\n| Config | Role | Expected | Result | Distinct states | Match |\n|---|---|---|---|---|---|`,
    );
    for (const result of results) {
      console.log(
        `| ${[
          result.row.config,
          result.row.role,
          result.row.expected === "holds"
            ? "holds"
            : `breaks ${result.row.expected.join(", ")}`,
          result.verdict === undefined
            ? "no run"
            : describeVerdict(result.verdict),
          result.states,
          result.problem === undefined ? "yes" : "NO",
        ].join(" | ")} |`,
      );
      if (result.problem !== undefined) problems.push(result.problem);
    }
    const rulesByConfig = new Map<string, string[]>();
    for (const row of runnable)
      rulesByConfig.set(
        row.config,
        configRules(await readFile(join(dir, `${row.config}.cfg`), "utf8")),
      );
    const missing = uncontrolledRules(runnable, rulesByConfig);
    for (const model of models) {
      const rules = [
        ...new Set(
          runnable
            .filter((row) => row.model === model)
            .flatMap((row) => rulesByConfig.get(row.config) ?? []),
        ),
      ];
      const without = missing.get(model) ?? [];
      for (const rule of without)
        problems.push(`${model}: no neg control breaks ${rule}`);
      if (without.length === 0)
        console.log(
          `\n${model}: each of its ${rules.length} rules has a neg control that breaks it: ${rules
            .map(
              (rule) =>
                `${rule} (${controlsOf(runnable, model, rule).join(", ")})`,
            )
            .join("; ")}`,
        );
    }
  }
  console.log(`\nRuns: ${outRoot}`);
  return problems;
}

const blobOf = (path: string) => {
  try {
    return git("hash-object", "--", path);
  } catch {
    return undefined;
  }
};

const fileNow = (path: string) => {
  const absolute = join(root, path);
  return existsSync(absolute)
    ? {
        blob: blobOf(path),
        text: readFileSync(absolute, "utf8"),
      }
    : { blob: undefined, text: undefined };
};

async function coverage(): Promise<string[]> {
  const problems: string[] = [];
  for (const dir of modelDirs()) {
    const recordPath = join(dir, "coverage.json");
    const record: CoverageRecord = existsSync(recordPath)
      ? await readCoverage(recordPath)
      : {};
    const models = [
      ...new Set((await manifestOf(dir)).map((row) => row.model)),
    ].filter(wanted);
    for (const model of models) {
      const entry = record[model];
      if (entry === undefined) {
        problems.push(
          `${model}: ${recordPath.slice(root.length + 1)} has no entry for it`,
        );
        continue;
      }
      try {
        git("merge-base", "--is-ancestor", entry.baseline, "HEAD");
      } catch {
        problems.push(
          `${model}: its baseline ${entry.baseline.slice(0, 9)} is not in the history of HEAD`,
        );
      }
      const drift = driftOf(entry, fileNow);
      if (drift.length === 0) {
        console.log(
          `${model}: its ${entry.files.length} covered files match the model as confirmed at ${entry.baseline.slice(0, 9)}.`,
        );
        continue;
      }
      problems.push(
        `${model} needs a check against the code: ${drift.join("; ")}. Compare the model with the code and update the model when they differ. Then run: mise run models:confirm ${model}`,
      );
    }
  }
  return problems;
}

async function confirm(): Promise<string[]> {
  if (names.length === 0)
    return ["Name the models to confirm: mise run models:confirm <Model>"];
  const problems: string[] = [];
  let baseline: string;
  try {
    baseline = git("merge-base", "HEAD", "origin/next");
  } catch {
    baseline = git("rev-parse", "HEAD");
  }
  for (const dir of modelDirs()) {
    const recordPath = join(dir, "coverage.json");
    if (!existsSync(recordPath)) continue;
    const record = { ...(await readCoverage(recordPath)) };
    let changed = false;
    for (const model of names) {
      const entry = record[model];
      if (entry === undefined) continue;
      const files = entry.files.map((file) => {
        const now = fileNow(file.path);
        if (now.blob === undefined)
          problems.push(`${model}: ${file.path} does not exist`);
        else if (
          file.machine !== undefined &&
          !(now.text ?? "").includes(`name: "${file.machine}"`)
        )
          problems.push(
            `${model}: ${file.path} does not define the machine "${file.machine}"`,
          );
        return { ...file, blob: now.blob ?? "" };
      });
      record[model] = { baseline, files };
      changed = true;
      console.log(
        `${model}: confirmed against ${files.length} files on ${baseline.slice(0, 9)}.`,
      );
    }
    if (changed)
      await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  }
  return problems;
}

const commands: Record<string, () => Promise<string[]>> = {
  check,
  coverage,
  confirm,
};

try {
  const action = command === undefined ? undefined : commands[command];
  if (action === undefined)
    throw new Error(
      "Usage: node packages/scripts/scripts/models.ts check|coverage|confirm [Model ...] [--keep DIR]",
    );
  const problems = await action();
  if (problems.length > 0) {
    for (const problem of problems) console.error(`MODEL ${problem}`);
    process.exitCode = 1;
  } else console.log(`\nmodels ${command}: no problems.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
