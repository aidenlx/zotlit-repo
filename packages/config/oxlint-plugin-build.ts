import { parse as parseJsonc } from "jsonc-parser";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, matchesGlob, resolve, sep } from "node:path";
import type { Expression } from "oxc-parser";
import { parseSync, Visitor as ProgramVisitor } from "oxc-parser";
import type { RuleTester } from "oxlint/plugins-dev";
import postcss from "postcss";

import { regex } from "@zotlit/config/regex";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type Member = Parameters<NonNullable<Visitor["MemberExpression"]>>[0];

function resolveBuildModule(specifier: string, importer: string): string {
  if (!specifier.startsWith("."))
    return createRequire(importer).resolve(specifier);
  const path = resolve(dirname(importer), specifier);
  const candidates = [
    path,
    `${path}.ts`,
    `${path}.tsx`,
    join(path, "index.ts"),
  ];
  if (path.endsWith(".js")) candidates.push(`${path.slice(0, -3)}.ts`);
  return candidates.find(existsSync) ?? path;
}

function staticString(
  node: NonNullable<Member["parent"]> | Expression | null | undefined,
): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw;
  if (
    node?.type === "TSAsExpression" ||
    node?.type === "TSSatisfiesExpression" ||
    node?.type === "TSNonNullExpression"
  )
    return staticString(node.expression);
  return undefined;
}

function importedString(
  specifier: string,
  importer: string,
  name: string,
): string | undefined {
  const file = resolveBuildModule(specifier, importer);
  const parsed = parseSync(file, readFileSync(file, "utf8"));
  for (const statement of parsed.program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    if (
      declaration?.type !== "VariableDeclaration" ||
      declaration.kind !== "const"
    )
      continue;
    for (const binding of declaration.declarations)
      if (binding.id.type === "Identifier" && binding.id.name === name)
        return staticString(binding.init);
  }
  return undefined;
}

export function buildModules(entry: string): Set<string> {
  const files = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const parsed = parseSync(file, readFileSync(file, "utf8"));
    if (parsed.errors.length > 0)
      throw new Error(`Cannot parse build module ${file}`);
    const imports = parsed.program.body.flatMap((node) =>
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ExportNamedDeclaration"
        ? node.source &&
          !("exportKind" in node && node.exportKind === "type") &&
          !("importKind" in node && node.importKind === "type")
          ? [node.source.value]
          : []
        : [],
    );
    new ProgramVisitor({
      ImportExpression(node) {
        const specifier = staticString(node.source);
        if (specifier !== undefined) imports.push(specifier);
      },
    }).visit(parsed.program);
    for (const specifier of imports) {
      if (
        !(
          specifier.startsWith(".") ||
          specifier.startsWith("#") ||
          specifier.startsWith("@zotlit/")
        )
      )
        continue;
      const target = resolveBuildModule(specifier, file);
      if (
        [".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs"].some((extension) =>
          target.endsWith(extension),
        ) &&
        !target.includes("/node_modules/")
      )
        visit(target);
    }
  };
  visit(resolve(entry));
  return files;
}

interface BuildPolicy {
  files: ReadonlySet<string>;
  tasks: Record<string, string[]>;
}

function propertyName(node: Member): string | undefined {
  if (!node.computed && node.property.type === "Identifier")
    return node.property.name;
  if (node.computed) return staticString(node.property);
  return undefined;
}

export function undeclaredEnvRule(builds: readonly BuildPolicy[]): Rule {
  return {
    meta: {
      type: "problem",
      docs: {
        description:
          "Declare each env variable that the plugin build or the docs build reads in its Turbo tasks.",
      },
      schema: [],
      messages: {
        undeclared:
          "Declare {{name}} in the env list of {{tasks}} (turbo.json of the package). Turbo runs the task in strict mode: a variable outside env does not reach the build and is not in the task hash, so a restored cache can hold the output of an earlier value.",
      },
    },
    create(context) {
      const tasks = builds
        .filter(({ files }) => files.has(context.filename))
        .flatMap((build) => Object.entries(build.tasks));
      if (tasks.length === 0) return {};
      return {
        MemberExpression(node) {
          const env = node.object;
          if (
            env.type !== "MemberExpression" ||
            propertyName(env) !== "env" ||
            env.object.type !== "Identifier" ||
            env.object.name !== "process"
          )
            return;
          if (
            node.parent.type === "AssignmentExpression" &&
            node.parent.left === node &&
            node.parent.operator === "="
          )
            return;
          let name = propertyName(node);
          if (!name && node.computed && node.property.type === "Identifier") {
            for (
              let scope = context.sourceCode.getScope(node);
              scope != null;
              scope = scope.upper!
            ) {
              const variable = scope.set.get(node.property.name);
              if (!variable) continue;
              const definition = variable.defs[0];
              if (
                definition?.node.type === "VariableDeclarator" &&
                definition.parent?.type === "VariableDeclaration" &&
                definition.parent.kind === "const"
              ) {
                name = staticString(definition.node.init);
              } else if (
                definition?.node.type === "ImportSpecifier" &&
                definition.parent?.type === "ImportDeclaration"
              ) {
                const imported = definition.node.imported;
                name = importedString(
                  definition.parent.source.value,
                  context.filename,
                  imported.type === "Identifier"
                    ? imported.name
                    : imported.value,
                );
              }
              break;
            }
          }
          if (!name || name === "GH_TOKEN" || name === "GITHUB_TOKEN") return;
          const missing = tasks
            .filter(
              ([, patterns]) =>
                !patterns.some(
                  (pattern) =>
                    !pattern.startsWith("!") && matchesGlob(name, pattern),
                ) ||
                patterns.some(
                  (pattern) =>
                    pattern.startsWith("!") &&
                    matchesGlob(name, pattern.slice(1)),
                ),
            )
            .map(([task]) => task);
          if (missing.length > 0)
            context.report({
              node,
              messageId: "undeclared",
              data: { name, tasks: missing.join(" and ") },
            });
        },
      };
    },
  };
}

const STYLESHEET_AT_RULES = new Set([
  "import",
  "reference",
  "source",
  "plugin",
  "config",
]);
const stylesheetParam = regex(
  "^(?:not\\s+)?(?:url\\(\\s*)?([\"']?)(?<path>[^\"'()\\s]+)\\1",
);

function stylesheetPaths(css: string): string[] {
  const paths: string[] = [];
  postcss.parse(css).walkAtRules((rule) => {
    if (!STYLESHEET_AT_RULES.has(rule.name)) return;
    const path = stylesheetParam.exec(rule.params)?.groups.path;
    if (path) paths.push(path);
  });
  return paths;
}

export function appPathRule({ root }: { root: string }): Rule {
  const packages = join(root, "packages") + sep;
  const apps = join(root, "apps") + sep;
  const inApps = (path: string) => path.startsWith(apps);
  return {
    meta: {
      type: "problem",
      docs: {
        description:
          "Forbid a package path into `apps/`; a host composes the package.",
      },
      messages: {
        module:
          "A package names no path inside apps/ ({{path}}): move the shared code down into a package, and let the host compose it.",
        stylesheet:
          "This stylesheet names a path inside apps/ ({{path}}): reference the theme of @zotlit/obsidian-kit/theme.css, and let the host name its sources.",
      },
      schema: [],
    },
    create(context) {
      const filename = resolve(context.filename);
      if (!filename.startsWith(packages)) return {};
      const check = (node: unknown, specifier: unknown) => {
        if (typeof specifier !== "string" || !specifier.startsWith(".")) return;
        const target = resolve(dirname(filename), specifier.split("?")[0]!);
        if (inApps(target)) {
          context.report({
            node: node as never,
            messageId: "module",
            data: { path: specifier },
          });
          return;
        }
        if (!target.endsWith(".css") || !existsSync(target)) return;
        for (const path of stylesheetPaths(readFileSync(target, "utf8"))) {
          if (path.startsWith(".") && inApps(resolve(dirname(target), path)))
            context.report({
              node: node as never,
              messageId: "stylesheet",
              data: { path },
            });
        }
      };
      const fromSource = (node: unknown) => {
        const source = (node as { source?: { value?: unknown } | null }).source;
        check(node, source?.value);
      };
      return {
        ImportDeclaration: fromSource,
        ExportNamedDeclaration: fromSource,
        ExportAllDeclaration: fromSource,
        ImportExpression: fromSource,
      };
    },
  };
}

const root = resolve(import.meta.dirname, "../..");
const readTurbo = (directory: string) =>
  parseJsonc(readFileSync(join(directory, "turbo.json"), "utf8")) as {
    tasks: Record<string, { env?: string[] }>;
  };
const rootTurbo = readTurbo(root);

function appBuild(
  app: string,
  configs: readonly string[],
  tasks: readonly string[],
): BuildPolicy {
  const directory = join(root, "apps", app);
  const turbo = readTurbo(directory);
  return {
    files: new Set(
      configs.flatMap((config) => [...buildModules(join(directory, config))]),
    ),
    tasks: Object.fromEntries(
      tasks.map((task) => {
        const local = turbo.tasks[task]?.env;
        const inherited = rootTurbo.tasks[task]?.env ?? [];
        return [
          `@zotlit/${app}#${task}`,
          local?.flatMap((name) =>
            name === "$TURBO_EXTENDS$" ? inherited : [name],
          ) ?? inherited,
        ];
      }),
    ),
  };
}

const TOOL_CONFIGS = [
  "oxfmt.config.ts",
  "oxlint.config.ts",
  "vitest.config.ts",
];
const docsConfigs = readdirSync(join(root, "apps/docs")).filter(
  (file) => file.endsWith(".config.ts") && !TOOL_CONFIGS.includes(file),
);

export const noUndeclaredEnv = undeclaredEnvRule([
  appBuild("obsidian", ["vite.config.ts"], ["build:dev", "dev"]),
  appBuild("docs", docsConfigs, ["build"]),
]);

type ObjectNode = Extract<
  Parameters<NonNullable<Visitor["Property"]>>[0]["value"],
  { type: "ObjectExpression" }
>;

function propertyValue(object: ObjectNode, name: string) {
  for (const property of object.properties)
    if (
      property.type === "Property" &&
      property.key.type === "Identifier" &&
      property.key.name === name
    )
      return property.value;
  return undefined;
}

export const strictExecutionOrder: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require output.strictExecutionOrder in the rolldownOptions of a plugin build.",
    },
    messages: {
      missing:
        "Set output: { strictExecutionOrder: true } in rolldownOptions. Without it, Effect's re-export paths can load before their initialization, and the plugin fails to load.",
    },
    schema: [],
  },
  create(context) {
    let found = false;
    return {
      Property(node) {
        if (
          node.key.type !== "Identifier" ||
          node.key.name !== "rolldownOptions" ||
          node.value.type !== "ObjectExpression"
        )
          return;
        found = true;
        const output = propertyValue(node.value, "output");
        const strict =
          output?.type === "ObjectExpression"
            ? propertyValue(output, "strictExecutionOrder")
            : undefined;
        if (strict?.type !== "Literal" || strict.value !== true)
          context.report({ node: node.key, messageId: "missing" });
      },
      "Program:exit"(node) {
        if (!found) context.report({ node, messageId: "missing" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-build" },
  rules: {
    "strict-execution-order": strictExecutionOrder,
    "no-undeclared-env": noUndeclaredEnv,
    "no-app-path": appPathRule({ root }),
  },
};
