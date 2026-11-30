import type { Runtime } from "#runtime-table";
import type { PublishedPlugin } from "#shell/plugins";
import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseSync } from "vite";

import {
  isGlobalRequire,
  isGuardedByTypeof,
  isReference,
  literalOf,
  walkScopes,
} from "#scope-walk";

export interface BundleReport {
  readonly name: string;
  readonly lines: readonly string[];
  readonly failures: readonly string[];
}

function requiredModules(file: string, code: string): string[] {
  const ids = new Set<string>();
  walkScopes(parseSync(file, code).program, ({ node }) => {
    if (node.type !== "CallExpression" || !isGlobalRequire(node.callee)) return;
    const id = literalOf(node.arguments[0]);
    if (id !== undefined) ids.add(id);
  });
  return [...ids].toSorted();
}

export function checkRequires(
  file: string,
  code: string,
  runtime: Runtime,
): { required: string[]; failures: string[] } {
  const required = requiredModules(file, code);
  return {
    required,
    failures: required
      .filter((id) => !runtime.modules.includes(id))
      .map(
        (id) =>
          `${file} requires "${id}", which ${runtime.title} does not give`,
      ),
  };
}

export function checkModuleLevelRequires(
  file: string,
  code: string,
  runtime: Runtime,
): string[] {
  const failures = new Set<string>();
  walkScopes(parseSync(file, code).program, ({ node, inFunction, resolve }) => {
    if (
      node.type !== "CallExpression" ||
      inFunction ||
      !isGlobalRequire(node.callee) ||
      (node.callee.type === "Identifier" && resolve("require"))
    )
      return;
    const id = literalOf(node.arguments[0]);
    if (id === undefined)
      failures.add(
        `${file} requires a computed name at its module level, which ${runtime.title} cannot hold`,
      );
    else if (!runtime.modules.includes(id))
      failures.add(
        `${file} requires "${id}" at its module level, which ${runtime.title} does not give`,
      );
  });
  return [...failures].toSorted();
}

export function checkFreeGlobals(
  file: string,
  code: string,
  runtime: Runtime,
): string[] {
  const lacking = new Set(runtime.withoutGlobals);
  const first = new Map<string, string>();
  if (lacking.size === 0) return [];
  walkScopes(
    parseSync(file, code).program,
    ({ node, parent, key, path, resolve }) => {
      if (
        node.type === "Identifier" &&
        lacking.has(node.name) &&
        !first.has(node.name) &&
        isReference(parent, key) &&
        !(parent?.type === "UnaryExpression" && parent.operator === "typeof") &&
        resolve(node.name) === undefined &&
        !isGuardedByTypeof(path, node.name)
      )
        first.set(
          node.name,
          code.slice(Math.max(0, node.start - 40), node.end + 40),
        );
    },
  );
  return [...first.keys()]
    .toSorted()
    .map(
      (name) =>
        `${file} reads the free global "${name}", which ${runtime.title} does not give, in ${JSON.stringify(first.get(name))}`,
    );
}

export interface BundleCode {
  readonly file: string;
  readonly code: string;
}

export async function bundleFile(path: string): Promise<BundleCode> {
  return { file: basename(path), code: await readFile(path, "utf8") };
}

export function developmentOnlyFailures(
  file: string,
  code: string,
  markers: readonly string[],
): string[] {
  return markers
    .filter((text) => code.includes(text))
    .map(
      (text) =>
        `${file} holds "${text}", which only a development build may hold`,
    );
}

export function checkBundleRuntime(
  name: string,
  {
    file,
    code,
    developmentOnly = [],
  }: BundleCode & { developmentOnly?: readonly string[] },
  runtime: Runtime,
): BundleReport {
  const { required, failures } = checkRequires(file, code, runtime);
  return {
    name,
    lines: [
      `${file} ${Buffer.byteLength(code).toLocaleString("en-US")} B`,
      `requires ${required.join(", ") || "nothing"}`,
    ],
    failures: [
      ...failures,
      ...checkFreeGlobals(file, code, runtime),
      ...developmentOnlyFailures(file, code, developmentOnly),
    ],
  };
}

function sizeLine(
  file: string,
  bytes: number,
  budget: number,
): { line: string; failure?: string } {
  const delta = bytes - budget;
  const line = `${file} ${bytes.toLocaleString("en-US")} B, budget ${budget.toLocaleString("en-US")} B`;
  return delta > 0
    ? {
        line,
        failure: `${file} is ${bytes.toLocaleString("en-US")} B, above its budget of ${budget.toLocaleString("en-US")} B by ${delta.toLocaleString("en-US")} B`,
      }
    : { line };
}

export async function checkBundle(
  name: string,
  plugin: Pick<
    PublishedPlugin,
    "profile" | "budget" | "runtime" | "moduleLevelRuntime" | "developmentOnly"
  >,
  appDir: string,
): Promise<BundleReport> {
  const { profile } = plugin;
  const distDir = join(appDir, "dist");
  const mainJs = await readFile(join(distDir, "main.js"), "utf8");
  const stylesBytes = profile.builtFiles.includes("styles.css")
    ? (await stat(join(distDir, "styles.css"))).size
    : 0;
  const pack = await profile.checkMain(
    mainJs,
    JSON.parse(await readFile(join(appDir, "package.json"), "utf8")),
    appDir,
  );
  const sizes = [
    sizeLine("main.js", Buffer.byteLength(mainJs), plugin.budget.mainJsBytes),
    sizeLine("styles.css", stylesBytes, plugin.budget.stylesCssBytes),
  ];
  const requires = checkRequires("main.js", mainJs, plugin.runtime);
  return {
    name,
    lines: [...sizes.map(({ line }) => line), ...pack.lines],
    failures: [
      ...sizes.flatMap(({ failure }) => (failure ? [failure] : [])),
      ...requires.failures,
      ...(plugin.moduleLevelRuntime
        ? checkModuleLevelRequires("main.js", mainJs, plugin.moduleLevelRuntime)
        : []),
      ...developmentOnlyFailures(
        "main.js",
        mainJs,
        plugin.developmentOnly ?? [],
      ),
      ...pack.failures,
    ],
  };
}
