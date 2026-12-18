import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";
import { matchesGlob, relative, resolve, sep } from "node:path";

import type { ZoneName } from "@zotlit/config/runtime-zones";

import { applyDirectives } from "./check-directives.ts";
import type {
  ModuleBoundary,
  RuntimePlan,
  RuntimeResult,
  Violation,
} from "./runtime-check.ts";
import { runtimeCheck } from "./runtime-check.ts";
import type {
  Finding,
  SecretAtSourceOptions,
  SecretRules,
  SecretSinkOptions,
} from "./secret-rules.ts";
import { Bindings, checkSecrets, SECRET_RULES } from "./secret-rules.ts";
import type { TsSession } from "./ts-program.ts";
import { openSession } from "./ts-program.ts";

export type {
  Finding,
  ModuleBoundary,
  SecretAtSourceOptions,
  SecretSinkOptions,
  Violation,
  ZoneName,
};

/**
 * For each file and rule, the last scope that matches the file and names the
 * rule wins. "off" turns the rule off for its files.
 */
export interface SecretScope {
  /** Globs from the check root. */
  readonly files: readonly string[];
  /** Globs from the check root. */
  readonly excludeFiles?: readonly string[];
  readonly "secret-at-source"?: SecretAtSourceOptions | "off";
  readonly "secret-sink"?: SecretSinkOptions | "off";
}

export interface ZotlitCheckConfig {
  /** The runtime zones to check (ADR 0117 of ZotLit Repo). */
  readonly zones?: readonly ZoneName[];
  /** Entry files, from the check root, each checked against its zone. */
  readonly builtRoots?: RuntimePlan["builtRoots"];
  /** Files that must not reach the modules a boundary forbids. */
  readonly boundaries?: readonly ModuleBoundary[];
  readonly secrets?: readonly SecretScope[];
  /** Globs, from the check root, that the secret rules skip. Git-ignored files are always skipped. */
  readonly ignore?: readonly string[];
  /** Compiler options for the program of the secret rules. */
  readonly compilerOptions?: Readonly<Record<string, unknown>>;
}

export function defineConfig(config: ZotlitCheckConfig): ZotlitCheckConfig {
  return config;
}

export interface CheckResult {
  readonly runtime: RuntimeResult;
  readonly secretFileCount: number;
  readonly findings: readonly Finding[];
}

const SECRET_OPTIONS: Readonly<Record<string, unknown>> = {
  target: "es2025",
  lib: ["es2025", "dom"],
  module: "esnext",
  moduleResolution: "bundler",
  jsx: "react-jsx",
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  allowImportingTsExtensions: true,
  resolveJsonModule: true,
  types: [],
};

function listFiles(root: string): string[] {
  try {
    return execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 },
    )
      .split("\0")
      .filter(Boolean);
  } catch {
    return globSync("**/*", {
      cwd: root,
      exclude: (name) => name === "node_modules" || name === ".git",
    }).map((file) => file.split(sep).join("/"));
  }
}

export function secretRulesOf(
  files: readonly string[],
  scopes: readonly SecretScope[],
  ignore: readonly string[] = [],
): Map<string, SecretRules> {
  const result = new Map<string, SecretRules>();
  for (const file of files) {
    if (ignore.some((glob) => matchesGlob(file, glob))) continue;
    let atSource: SecretAtSourceOptions | "off" | undefined;
    let sink: SecretSinkOptions | "off" | undefined;
    for (const scope of scopes) {
      if (
        !scope.files.some((glob) => matchesGlob(file, glob)) ||
        (scope.excludeFiles ?? []).some((glob) => matchesGlob(file, glob))
      )
        continue;
      atSource = scope["secret-at-source"] ?? atSource;
      sink = scope["secret-sink"] ?? sink;
    }
    const rules: SecretRules = {
      ...(atSource !== undefined && atSource !== "off" ? { atSource } : {}),
      ...(sink !== undefined && sink !== "off" ? { sink } : {}),
    };
    if (rules.atSource !== undefined || rules.sink !== undefined)
      result.set(file, rules);
  }
  return result;
}

/** Runs the runtime check and the secret rules of a config in one compiler process. */
export function runCheck(
  root: string,
  config: ZotlitCheckConfig,
  session?: TsSession,
): CheckResult {
  if (!session) {
    using own = openSession(root);
    return runCheck(root, config, own);
  }
  const runtime = runtimeCheck(
    root,
    {
      zones: config.zones,
      builtRoots: config.builtRoots,
      boundaries: config.boundaries,
    },
    session,
  );
  const rules = secretRulesOf(
    listFiles(root),
    config.secrets ?? [],
    config.ignore,
  );
  const findings: Finding[] = [];
  if (rules.size > 0) {
    const files = [...rules.keys()].map((file) => resolve(root, file));
    using program = session.program(files, {
      ...SECRET_OPTIONS,
      ...config.compilerOptions,
    });
    const bindings = new Bindings(program.checker);
    const known = new Set<string>(SECRET_RULES);
    for (const [file, fileRules] of rules) {
      const path = resolve(root, file);
      const source = program.sourceFile(path);
      if (!source) continue;
      findings.push(
        ...applyDirectives(
          source,
          checkSecrets(source, bindings, { rules: fileRules, root }),
          known,
        ),
      );
    }
  }
  return { runtime, secretFileCount: rules.size, findings };
}

/** The report of a run, as the bin prints it, and whether it passes. */
export function formatResult(
  root: string,
  { runtime, secretFileCount, findings }: CheckResult,
  seconds: string,
): {
  readonly errors: string[];
  readonly summary: string;
  readonly ok: boolean;
} {
  const violations: Violation[] = [
    ...runtime.zones,
    ...runtime.builtRoots,
    ...runtime.boundaries,
  ].flatMap(({ violations: found }) => found);
  const errors = [
    ...violations.map(
      ({ file, rule, chain }) =>
        `${file}\n  ${rule}\n  ${chain.join("\n  → ")}`,
    ),
    ...findings.map(
      ({ file, line, column, rule, message }) =>
        `${relative(root, file)}:${line}:${column}: ${message} [${rule}]`,
    ),
  ];
  const parts = [
    ...runtime.zones.map(({ zone, files }) => `${zone} ${files} files`),
    ...runtime.builtRoots.map(
      ({ zone, files }) => `${files} built root(s) in ${zone}`,
    ),
    ...runtime.boundaries.map(
      ({ files }) => `${files} file(s) behind a module boundary`,
    ),
    ...(secretFileCount > 0
      ? [`${secretFileCount} file(s) under the secret rules`]
      : []),
  ].join(", ");
  const count = violations.length + findings.length;
  const summary =
    count === 0
      ? `zotlit-check: ${parts}, no finding (${seconds} s).`
      : `zotlit-check: ${count} finding(s) in ${parts} (${seconds} s).${violations.length > 0 ? " Runtime zones: see docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md of ZotLit Repo." : ""}`;
  return { errors, summary, ok: count === 0 };
}
