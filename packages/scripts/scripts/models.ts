#!/usr/bin/env node
import type { ManifestRow, Verdict } from "#models";
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import {
  configRules,
  selectionProblems,
  controlsOf,
  TYPE_RULE,
  viewProblems,
  describeVerdict,
  judge,
  parseManifest,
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
  options: { folder: { type: "string" }, keep: { type: "string" } },
});
const [command, ...names] = positionals;

const modelDirs = () =>
  git(
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    `:(glob)${values.folder ?? "**/models"}/MANIFEST.md`,
  )
    .split("\n")
    .filter(Boolean)
    .map((path) => join(root, dirname(path)));

const manifestOf = async (dir: string) =>
  parseManifest(await readFile(join(dir, "MANIFEST.md"), "utf8"));

const wanted = (model: string) => names.length === 0 || names.includes(model);

const STATECHART_REPO = "https://github.com/cursor/plugins.git";
const STATECHART_COMMIT = "ab87fbc2134ca71833bfb23e44ac4cb398960053";
const STATECHART_DIR = "pstack/skills/statechart/scripts";

async function pstackStatechart(): Promise<string> {
  const home = join(tmpdir(), "zotlit-statechart");
  const checkout = join(home, STATECHART_COMMIT);
  const script = join(checkout, STATECHART_DIR, "statechart");
  if (existsSync(script)) return script;
  await mkdir(home, { recursive: true });
  const fetching = await mkdtemp(join(home, "fetch-"));
  const inFetch = (...args: string[]) =>
    execFileSync("git", ["-C", fetching, ...args], { stdio: "pipe" });
  try {
    inFetch("init", "--quiet");
    inFetch("remote", "add", "origin", STATECHART_REPO);
    inFetch("sparse-checkout", "set", STATECHART_DIR);
    inFetch(
      "fetch",
      "--quiet",
      "--depth",
      "1",
      "--filter=blob:none",
      "origin",
      STATECHART_COMMIT,
    );
    inFetch("checkout", "--quiet", "FETCH_HEAD");
    await rename(fetching, checkout);
  } finally {
    await rm(fetching, { recursive: true, force: true });
  }
  return script;
}

interface Tool {
  readonly command: readonly string[];
  readonly name: string;
}

function zotlitHome(): string | undefined {
  const primary = resolve(root, git("rev-parse", "--git-common-dir"), "..");
  return [
    process.env["ZOTLIT_HOME"],
    join(root, "..", "zotlit-home"),
    join(primary, "..", "zotlit-home"),
  ].find(
    (path) =>
      path !== undefined &&
      path !== "" &&
      existsSync(join(path, "tools", "statechart")),
  );
}

async function statechart(): Promise<Tool> {
  const own = process.env["STATECHART"];
  if (own !== undefined && own !== "")
    return { command: [own], name: `STATECHART: ${own}` };
  const home = zotlitHome();
  if (home !== undefined)
    return {
      command: ["mise", "-C", home, "run", "--quiet", "statechart", "--"],
      name: `the statechart tool of zotlit-home in ${home}, engine ${process.env["STATECHART_ENGINE"] === "tlc" ? "TLC" : "tlx"}`,
    };
  return {
    command: [await pstackStatechart()],
    name: `the statechart tool of pstack at ${STATECHART_COMMIT.slice(0, 9)}, engine TLC`,
  };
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
  readonly tool: Tool;
  readonly dir: string;
  readonly outRoot: string;
}

async function runRow(
  { tool, dir, outRoot }: RunPlace,
  row: ManifestRow,
): Promise<RunResult> {
  const out = join(outRoot, row.config);
  const args = [
    join(dir, `${row.model}.tla`),
    "--config",
    join(dir, `${row.config}.cfg`),
    ...(row.view === "" ? [] : ["--view", join(dir, row.view)]),
    "--out",
    out,
  ];
  const [file = "", ...head] = tool.command;
  const result = await run(file, [...head, ...args], {
    maxBuffer: 1 << 26,
  }).then(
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
    ...tlc.matchAll(/\d+ distinct states found, \d+ states left on queue/g),
  ]
    .pop()?.[0]
    .split(/\D+/);
  const states =
    /(?<=TLC reached )[\d,]+(?= states)/.exec(text)?.[0] ??
    (found === undefined
      ? "?"
      : `${found[0]}${found[1] === "0" ? "" : " (stopped at the first break)"}`);
  const problem =
    judge(row, verdict) ??
    (row.role === "chart" && !existsSync(join(out, "chart.mmd"))
      ? `${row.config}: the chart run drew no chart.mmd`
      : undefined);
  return { row, verdict, states, problem };
}

async function check(): Promise<string[]> {
  const dirs = modelDirs();
  const manifests = await Promise.all(
    dirs.map(async (dir) => ({
      dir,
      path: join(dir.slice(root.length + 1), "MANIFEST.md"),
      rows: await manifestOf(dir),
    })),
  );
  const selection = selectionProblems(names, manifests);
  if (selection.length > 0) return selection;
  const tool = await statechart();
  console.log(`Tool: ${tool.name}`);
  const outRoot =
    values.keep === undefined
      ? await mkdtemp(join(tmpdir(), "zotlit-models-"))
      : resolve(values.keep);
  await mkdir(outRoot, { recursive: true });
  const problems: string[] = [];
  for (const { dir, rows: all } of manifests) {
    const rows = all.filter((row) => wanted(row.model));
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
      runRow({ tool, dir, outRoot }, row),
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
    const modelText = new Map<string, string>();
    for (const row of runnable) {
      const cfg = await readFile(join(dir, `${row.config}.cfg`), "utf8");
      rulesByConfig.set(row.config, configRules(cfg));
      if (!modelText.has(row.model))
        modelText.set(
          row.model,
          await readFile(join(dir, `${row.model}.tla`), "utf8"),
        );
      problems.push(
        ...viewProblems(row.config, cfg, modelText.get(row.model) ?? ""),
      );
    }
    const missing = uncontrolledRules(runnable, rulesByConfig);
    for (const model of models) {
      const rules = [
        ...new Set(
          runnable
            .filter((row) => row.model === model)
            .flatMap((row) => rulesByConfig.get(row.config) ?? [])
            .filter((rule) => rule !== TYPE_RULE),
        ),
      ];
      const without = missing.get(model) ?? [];
      for (const rule of without)
        problems.push(`${model}: no neg control or observation breaks ${rule}`);
      if (without.length === 0)
        console.log(
          `\n${model}: each of its ${rules.length} rules has a neg control or an observation that breaks it: ${rules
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

const commands: Record<string, () => Promise<string[]>> = {
  check,
};

try {
  const action = command === undefined ? undefined : commands[command];
  if (action === undefined)
    throw new Error(
      "Usage: node packages/scripts/scripts/models.ts check [Model ...] [--folder FOLDER] [--keep DIR]",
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
