import type { Operand } from "#scope-walk";
import { regex } from "arkregex";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync as parseProgram } from "vite";

import { literalOf, walkScopes } from "#scope-walk";

const sourceFile = regex("\\.[cm]?[jt]sx?$");
const configFile = regex(
  "(?:^|/)(?:oxlint\\.config\\.[cm]?[jt]s|\\.oxlintrc\\.json)$",
);
const directive = regex(
  "^\\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?\\b",
);
const rule = regex(
  "\\bzotlit-tests/(?:no-source-text|no-internal-mock|no-markup-assertion)\\b",
);
const fakeRule = regex("\\bzotlit-effect-tests/typed-fake\\b");
const guardedRules = new Set([
  "zotlit-tests/no-source-text",
  "zotlit-tests/no-internal-mock",
  "zotlit-tests/no-markup-assertion",
  "zotlit-effect-tests/typed-fake",
]);
const enabledSeverities = new Set<unknown>(["warn", "error", "deny", 1, 2]);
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

const domEnvironment = regex("happy-dom|jsdom");
const docsComponentTest = regex("^apps/docs/.*\\.test\\.tsx$");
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
const domFix = `Prove UI behaviour with a pure function in a *.test.ts file plus the e2e journey or a browser check (policies/testing-strategy.md). DOM environments run only in ${[...domWorkspaces].join(", ")}.`;

function workspaceOf(file: string) {
  return file.split("/").slice(0, 2).join("/");
}

export interface DomTestTree {
  projects: VitestProject[];
  directives: EnvironmentDirective[];
  files: string[];
}

export function domTestErrors({
  projects,
  directives,
  files,
}: DomTestTree): string[] {
  const errors: string[] = [];
  const exempt = (file: string) => domWorkspaces.has(workspaceOf(file));
  for (const { config, name, environment } of projects)
    if (environment && domEnvironment.test(environment) && !exempt(config))
      errors.push(
        `${config}: Vitest project ${name ?? "(default)"} runs in ${environment}. ${domFix}`,
      );
  for (const { file, line, environment } of directives)
    if (domEnvironment.test(environment) && !exempt(file))
      errors.push(`${file}:${line}: ${environment} environment. ${domFix}`);
  for (const file of files)
    if (docsComponentTest.test(file))
      errors.push(`${file}: docs component test. ${domFix}`);
  return errors;
}

export function disabledTestRuleErrors(file: string, source: string): string[] {
  const disabled = new Set<string>();
  walkScopes(parseProgram(file, source).program, ({ node, resolve }) => {
    if (node.type !== "Property") return;
    const follow = (start: Operand | null | undefined) => {
      const seen = new Set<string>();
      let operand = start;
      while (operand?.type === "Identifier" && !seen.has(operand.name)) {
        seen.add(operand.name);
        operand = resolve(operand.name)?.init;
      }
      return operand ?? undefined;
    };
    const name = node.computed
      ? literalOf(follow(node.key as Operand))
      : node.key.type === "Identifier"
        ? node.key.name
        : literalOf(node.key as Operand);
    if (name === undefined || !guardedRules.has(name)) return;
    const value = follow(node.value as Operand);
    const severity = follow(
      value?.type === "ArrayExpression" ? value.elements[0] : value,
    );
    if (severity?.type !== "Literal" || !enabledSeverities.has(severity.value))
      disabled.add(name);
  });
  return [...disabled].map((name) => `${file}: ${name} must stay enabled`);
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
    const config = file !== "oxlint.config.ts" && configFile.test(file);
    const test = testSource.test(file);
    if (!config && !test && !(tracked.has(file) && sourceFile.test(file)))
      continue;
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
      for (const comment of comments) {
        const rules = comment.value.split("--")[0] ?? "";
        if (
          directive.test(rules) &&
          (rule.test(rules) || fakeRule.test(rules))
        ) {
          const line = source.slice(0, comment.start).split("\n").length;
          errors.push(`${file}:${line}: test-rule disable directive`);
        }
      }
    }
    if (config) errors.push(...disabledTestRuleErrors(file, source));
  }
  errors.push(...domTestErrors({ projects, directives, files }));
  return errors;
}
