import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { OxlintOverride } from "oxlint";

import {
  loadOxlintConfig,
  oxlintConfigFiles,
} from "@zotlit/config/oxlint-configs";
import { testRules } from "@zotlit/config/oxlint-test-rules";
import { regex } from "@zotlit/config/regex";

import { testRule, testRuleConfigErrors } from "./oxlint-config.ts";
import { pluginPackages } from "./plugin-packages.ts";

const sourceFile = regex("\\.[cm]?[jt]sx?$");
/** Oxlint's grammar of a disable comment (match_directive and collect_rule_names in its disable_directives.rs): the directive ends at white space, "--" or a "-" between white space starts the reason, and white space or a comma ends a rule name. */
const directive = regex(
  "^\\p{White_Space}*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?<rules>(?:\\p{White_Space}[\\s\\S]*)?)$",
  "u",
);
const directiveReason = regex(
  "--|(?<=\\p{White_Space})-(?=\\p{White_Space})",
  "u",
);
const directiveSeparator = regex("[\\p{White_Space},]+", "u");
const ruleName = regex("^@?[a-z][\\w-]*(?:/[\\w-]+)*$", "i");
const generatedSource = regex("\\.gen\\.ts$");
const environmentDirective = regex(
  "^\\s*\\*?\\s*@vitest-environment\\s+(\\S+)",
);
const testSource = regex("\\.test\\.[cm]?[jt]sx?$");

export interface VitestProject {
  config: string;
  name?: string;
  environment?: string;
}

export interface EnvironmentDirective {
  file: string;
  line: number;
  environment: string;
}

const domWorkspaces = new Set([
  "apps/obsidian",
  "apps/reader",
  "packages/annotations",
  "packages/citations",
  "packages/library-view",
  "packages/notes",
  "packages/obsidian-kit",
  "packages/plugin-kernel",
  "packages/plugin-services",
  "packages/plugin-shell",
  "packages/query-views",
  "packages/template-workbench",
  "packages/ui",
]);
const domFix = `Prove UI behaviour with pure Node logic plus a running-app e2e journey or browser check (policies/ui-testing.md). Simulated DOM and custom Vitest environments run only in ${[...domWorkspaces].join(", ")}.`;

function isNonNodeEnvironment(environment: string | undefined): boolean {
  return environment !== undefined && environment !== "node";
}

function workspaceOf(file: string) {
  return file.split("/").slice(0, 2).join("/");
}

export interface DomTestTree {
  projects: VitestProject[];
  directives: EnvironmentDirective[];
}

export function domTestErrors({ projects, directives }: DomTestTree): string[] {
  const errors: string[] = [];
  const exempt = (file: string) => domWorkspaces.has(workspaceOf(file));
  for (const { config, name, environment } of projects)
    if (isNonNodeEnvironment(environment) && !exempt(config))
      errors.push(
        `${config}: Vitest project ${name ?? "(default)"} runs in ${environment}. ${domFix}`,
      );
  for (const { file, line, environment } of directives)
    if (isNonNodeEnvironment(environment) && !exempt(file))
      errors.push(`${file}:${line}: ${environment} environment. ${domFix}`);
  return errors;
}

/** The entries of testRules that the config of a folder takes. Oxlint reads only the nearest config of a file. */
export function testRuleEntries(root: string): Map<string, OxlintOverride[]> {
  const plugins = ["apps/obsidian", "apps/reader"].flatMap((host) => [
    host,
    ...pluginPackages(join(root, host)).map((each) =>
      relative(realpathSync(root), each.root),
    ),
  ]);
  return new Map([
    [".", [...testRules.base, ...testRules.journeys]],
    ...plugins.map((folder): [string, OxlintOverride[]] => [
      folder,
      [...testRules.base, ...testRules.effectPlugin, ...testRules.pluginCode],
    ]),
    ["apps/zotero", [...testRules.base, ...testRules.effectPlugin]],
  ]);
}

/** Reports a disable comment that names a test rule, or that names no rule and so turns off all of them. A generated file can have the second one. */
export function testRuleDirectiveError(
  comment: string,
  { generated = false } = {},
): string | undefined {
  const list = directive.exec(comment)?.groups.rules;
  if (list === undefined) return undefined;
  const [names = ""] = list.split(directiveReason);
  const rules = names
    .split(directiveSeparator)
    .filter((name) => ruleName.test(name));
  if (rules.length === 0)
    return generated
      ? undefined
      : "this disable comment names no rule, so it turns off the test rules too. Name the rule.";
  return rules.some((rule) => testRule.test(rule))
    ? "this comment turns off a test rule. Fix the finding, or change the rule for every file."
    : undefined;
}

export async function checkTestPolicy(
  root: string,
  files: string[],
  projects: VitestProject[],
): Promise<string[]> {
  const errors: string[] = [];
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 1 << 26,
    }).split("\0"),
  );
  const require = createRequire(import.meta.url);
  const configRequire = createRequire(require.resolve("@zotlit/config/oxlint"));
  const { parseSync } = (await import(
    pathToFileURL(configRequire.resolve("oxc-parser")).href
  )) as {
    parseSync: (
      file: string,
      source: string,
    ) => { comments: { value: string; start: number; end: number }[] };
  };
  const directives: EnvironmentDirective[] = [];
  for (const file of files) {
    const test = testSource.test(file);
    if (!test && !(tracked.has(file) && sourceFile.test(file))) continue;
    const source = readFileSync(join(root, file), "utf8");
    const comments = parseSync(file, source).comments;
    if (test)
      for (const comment of comments) {
        const environment = environmentDirective.exec(comment.value)?.[1];
        if (environment)
          directives.push({
            file,
            line: source.slice(0, comment.start).split("\n").length,
            environment,
          });
      }
    if (tracked.has(file)) {
      const generated = generatedSource.test(file);
      for (const comment of comments) {
        const error = testRuleDirectiveError(comment.value, { generated });
        if (error) {
          const line = source.slice(0, comment.start).split("\n").length;
          errors.push(`${file}:${line}: ${error}`);
        }
      }
    }
  }
  const entries = testRuleEntries(root);
  const configs = new Set([
    ...oxlintConfigFiles,
    ...[...entries.keys()].map((folder) => join(folder, "oxlint.config.ts")),
  ]);
  for (const file of configs) {
    const folder = dirname(file);
    const config = existsSync(join(root, file))
      ? await loadOxlintConfig(file)
      : {};
    for (const error of testRuleConfigErrors(config, entries.get(folder)))
      errors.push(`${file}: ${error}`);
    if (
      [...entries.keys()].some((owner) => folder.startsWith(`${owner}/`)) ||
      `${folder}/`.startsWith("packages/e2e/")
    )
      errors.push(
        `${file}: Oxlint reads only the nearest config of a file, so this one takes test rules away from its folder. Move its entries to the config above it.`,
      );
  }
  errors.push(...domTestErrors({ projects, directives }));
  return errors;
}
