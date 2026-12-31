#!/usr/bin/env node
import type { TestUse, VitestProject } from "#simulated-dom";
import type { CollectionConfig } from "#test-gates";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadConfigFromFile as viteLoadConfigFromFile } from "vite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { regex } from "@zotlit/config/regex";

import {
  countTestUse,
  lowerSimulatedDomBaseline,
  readSimulatedDomBaseline,
  SIMULATED_DOM_BASELINE,
  simulatedDomCounts,
  simulatedDomErrors,
  testEnvironment,
  writeSimulatedDomBaseline,
} from "#simulated-dom";
import {
  matchesCollection,
  matchesNodeTest,
  projectCollection,
} from "#test-gates";
import { checkTestPolicy } from "#test-policy";

const { lowerBaseline } = await yargs(hideBin(process.argv))
  .option("lower-baseline", {
    type: "boolean",
    default: false,
    describe: `Lower the numbers of ${SIMULATED_DOM_BASELINE} to the present ones`,
  })
  .strict()
  .parse();
const root = resolve(import.meta.dirname, "../../..");
const gitFiles = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\0")
  .filter((file) => file !== "" && existsSync(join(root, file)));
const testFile = regex("\\.(?:test\\.[cm]?[jt]sx?|e2e\\.ts)$");
const tests = [
  ...new Set(gitFiles.filter((file) => testFile.test(file))),
].sort();
const collected = new Set<string>();
const vitestProjects: VitestProject[] = [];
const packageFiles = gitFiles.filter((file) =>
  regex("^(?:apps|packages)/[^/]+/package\\.json$").test(file),
);
const JOURNEY_SCRIPTS: Record<string, string[]> = {
  "packages/e2e/package.json": ["e2e", "docs-walk", "mobile", "ios-reader"],
  "apps/obsidian/package.json": ["measure:phone-search"],
};
const extensions = ["ts", "mts", "cts", "js", "mjs", "cjs"];

interface ViteConfigApi {
  loadConfigFromFile: (
    ...args: Parameters<typeof viteLoadConfigFromFile>
  ) => Promise<{ config: CollectionConfig } | null>;
  mergeConfig: (
    defaults: CollectionConfig,
    overrides: CollectionConfig,
  ) => CollectionConfig;
}

interface VitestConfigApi {
  configDefaults: { include: string[]; exclude: string[] };
}

interface GlobApi {
  glob: (
    pattern: string,
    options: {
      cwd: string;
      absolute: boolean;
      expandDirectories: boolean;
      onlyFiles: boolean;
    },
  ) => Promise<string[]>;
}

function isViteConfigApi(value: unknown): value is ViteConfigApi {
  return (
    typeof value === "object" &&
    value !== null &&
    "loadConfigFromFile" in value &&
    typeof value.loadConfigFromFile === "function" &&
    "mergeConfig" in value &&
    typeof value.mergeConfig === "function"
  );
}

function isVitestConfigApi(value: unknown): value is VitestConfigApi {
  return (
    typeof value === "object" &&
    value !== null &&
    "configDefaults" in value &&
    typeof value.configDefaults === "object" &&
    value.configDefaults !== null &&
    "include" in value.configDefaults &&
    Array.isArray(value.configDefaults.include) &&
    "exclude" in value.configDefaults &&
    Array.isArray(value.configDefaults.exclude)
  );
}

function isGlobApi(value: unknown): value is GlobApi {
  return (
    typeof value === "object" &&
    value !== null &&
    "glob" in value &&
    typeof value.glob === "function"
  );
}

async function collectVitest(cwd: string, args: string[]) {
  const require = createRequire(join(cwd, "package.json"));
  const vitestRequire = createRequire(require.resolve("vitest/package.json"));
  const vite: unknown = await import(
    pathToFileURL(vitestRequire.resolve("vite")).href
  );
  const vitestConfig: unknown = await import(
    pathToFileURL(require.resolve("vitest/config")).href
  );
  const tinyglobby: unknown = await import(
    pathToFileURL(vitestRequire.resolve("tinyglobby")).href
  );
  if (
    !isViteConfigApi(vite) ||
    !isVitestConfigApi(vitestConfig) ||
    !isGlobApi(tinyglobby)
  )
    throw new Error(`Cannot load Vite, Vitest or tinyglobby for ${cwd}`);
  const { loadConfigFromFile, mergeConfig } = vite;
  const { configDefaults } = vitestConfig;
  const { glob } = tinyglobby;
  const configIndex = args.findIndex(
    (arg) => arg === "--config" || arg === "-c",
  );
  const configFile =
    configIndex >= 0
      ? args[configIndex + 1]
      : args.find((arg) => arg.startsWith("--config="))?.slice(9);
  const optionsWithValues = new Set([
    "--config",
    "-c",
    "--reporter",
    "--maxWorkers",
  ]);
  const filters = args.filter(
    (arg, index) =>
      !arg.startsWith("-") && !optionsWithValues.has(args[index - 1] ?? ""),
  );
  const selected =
    configFile ??
    ["vitest", "vite"]
      .flatMap((name) =>
        extensions.map((extension) => `${name}.config.${extension}`),
      )
      .find((file) => existsSync(join(cwd, file)));
  const previous = process.cwd();
  let config: CollectionConfig;
  try {
    process.chdir(cwd);
    const loaded = selected
      ? await loadConfigFromFile(
          { command: "serve", mode: "test" },
          resolve(cwd, selected),
          cwd,
          "silent",
        )
      : { config: {} };
    if (loaded == null) throw new Error(`Cannot load Vitest config in ${cwd}`);
    config = loaded.config;
  } finally {
    process.chdir(previous);
  }
  const projectRoot = resolve(cwd, config.root ?? ".");
  const { projects, ...test } = config.test ?? {};
  if (!projects) {
    collect(config, cwd);
    return;
  }
  for (const project of projects) {
    if (typeof project === "string") {
      const paths = await glob(project, {
        cwd: projectRoot,
        absolute: true,
        expandDirectories: false,
        onlyFiles: false,
      });
      for (const path of paths) {
        const filename = existsSync(join(path, "package.json"))
          ? extensions
              .map((extension) => join(path, `vitest.config.${extension}`))
              .find(existsSync)
          : path;
        if (!filename) throw new Error(`Cannot resolve Vitest project ${path}`);
        await collectVitest(dirname(filename), [
          "--config",
          filename,
          ...filters,
        ]);
      }
      continue;
    }
    if (typeof project.extends === "string") {
      const loaded = await loadConfigFromFile(
        { command: "serve", mode: "test" },
        resolve(projectRoot, project.extends),
        projectRoot,
        "silent",
      );
      if (!loaded)
        throw new Error(`Cannot load project extends ${project.extends}`);
      const merged = mergeConfig(loaded.config, project);
      collect(merged, projectRoot);
    } else
      collect(
        project.extends
          ? mergeConfig({ ...config, root: projectRoot, test }, project)
          : project,
        projectRoot,
      );
  }
  function collect(project: CollectionConfig, cwd: string) {
    const collection = {
      ...projectCollection(project, cwd, configDefaults),
      filters,
    };
    const files = tests.filter((file) =>
      matchesCollection(join(root, file), collection),
    );
    for (const file of files) collected.add(file);
    vitestProjects.push({ environment: project.test?.environment, files });
  }
}

for (const file of ["package.json", ...packageFiles]) {
  const manifest = JSON.parse(readFileSync(join(root, file), "utf8")) as {
    scripts?: Record<string, string>;
  };
  const commands =
    file === "package.json"
      ? [manifest.scripts?.["test:eval-runtime"]]
      : [
          manifest.scripts?.test,
          ...(JOURNEY_SCRIPTS[file] ?? []).map(
            (name) => manifest.scripts?.[name],
          ),
        ];
  for (const command of commands) {
    if (!command) continue;
    for (const segment of command.split("&&")) {
      const words = segment
        .trim()
        .split(regex("\\s+"))
        .map((word) => word.replace(regex("^['\"]|['\"]$", "g"), ""));
      const cwd = join(root, dirname(file));
      if (words[0] === "turbo") continue;
      if (words[0] === "vitest" && words[1] === "run")
        await collectVitest(cwd, words.slice(2));
      else if (words[0] === "node" && words.includes("--test")) {
        const patterns = words
          .slice(words.indexOf("--test") + 1)
          .filter((word) => !word.startsWith("-"));
        for (const test of tests)
          if (matchesNodeTest(join(root, test), cwd, patterns))
            collected.add(test);
      } else
        throw new Error(
          `Unsupported test gate in ${relative(root, cwd)}: ${segment.trim()}`,
        );
    }
  }
}
const ungated = tests.filter((file) => !collected.has(file));
if (ungated.length > 0) {
  console.error(
    `${ungated.length} test file(s) run in no package test gate:\n${ungated.map((file) => `  ${file}`).join("\n")}`,
  );
  process.exitCode = 1;
} else
  console.log(
    `check-test-gates: ${tests.length} test files, all collected by a gate.`,
  );

const simulated = new Map<string, TestUse>();
for (const file of tests) {
  const owners = vitestProjects.filter(({ files }) => files.includes(file));
  if (owners.length === 0) continue;
  const source = readFileSync(join(root, file), "utf8");
  if (testEnvironment(source, owners) !== "node")
    simulated.set(file, countTestUse(file, source));
}
const counts = simulatedDomCounts(simulated);
const baselineFolder = join(root, SIMULATED_DOM_BASELINE);
let baseline = readSimulatedDomBaseline(baselineFolder);
if (lowerBaseline) {
  baseline = lowerSimulatedDomBaseline(counts, baseline);
  writeSimulatedDomBaseline(baselineFolder, baseline);
}
console.log(
  `check-test-gates: ${simulated.size} test files run in a simulated DOM, ${Object.keys(counts.cases).length} of them outside packages/ui and packages/obsidian-kit.`,
);

const policyErrors = [
  ...(await checkTestPolicy(root, gitFiles)),
  ...simulatedDomErrors(counts, baseline),
];
if (policyErrors.length > 0) {
  console.error(
    `Test policy violations:\n${policyErrors.map((error) => `  ${error}`).join("\n")}`,
  );
  process.exitCode = 1;
}
