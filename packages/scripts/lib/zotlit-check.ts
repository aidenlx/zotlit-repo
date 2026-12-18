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
 * One entry of the secret rules, as an override of an oxlint config: the
 * last entry whose files hold a file and that names a rule gives that rule's
 * options for the file, and "off" turns the rule off there.
 */
export interface SecretScope {
  /** Globs from the check root. */
  readonly files: readonly string[];
  readonly excludeFiles?: readonly string[];
  readonly "secret-at-source"?: SecretAtSourceOptions | "off";
  readonly "secret-sink"?: SecretSinkOptions | "off";
}

export interface ZotlitCheckConfig {
  /** Each zone whose files the runtime check reads (ADR 0117 of ZotLit Repo). */
  readonly zones?: readonly ZoneName[];
  /** Built roots, from the check root, each checked against its zone. */
  readonly builtRoots?: RuntimePlan["roots"];
  /** Sets of files that must not reach some modules through any import chain. */
  readonly boundaries?: readonly ModuleBoundary[];
  /** Where secret-at-source and secret-sink apply, and their options. */
  readonly secrets?: readonly SecretScope[];
  /** Globs, from the check root, of files that no secret rule reads, as the ignorePatterns of an oxlint config. Git-ignored files are left out too. */
  readonly ignore?: readonly string[];
  /** Compiler options of the program that the secret rules read. */
  readonly compilerOptions?: Readonly<Record<string, unknown>>;
}

export function defineConfig(config: ZotlitCheckConfig): ZotlitCheckConfig {
  return config;
}

export interface CheckResult {
  readonly runtime: RuntimeResult;
  /** The files that a secret rule read. */
  readonly secretFiles: number;
  /** The findings of the secret rules and of the directives, after the directives. */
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

/** The files of the root that git does not ignore, with "/" between the parts. */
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

/** The options of each secret rule for each file that one of them reads. */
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
      roots: config.builtRoots,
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
  return { runtime, secretFiles: rules.size, findings };
}

/** The report of a run, as the bin prints it, and whether it passes. */
export function formatResult(
  root: string,
  { runtime, secretFiles, findings }: CheckResult,
  seconds: string,
): {
  readonly errors: string[];
  readonly summary: string;
  readonly ok: boolean;
} {
  const violations: Violation[] = [
    ...runtime.zones,
    ...runtime.roots,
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
    ...runtime.roots.map(
      ({ zone, files }) => `${files} built root(s) in ${zone}`,
    ),
    ...runtime.boundaries.map(
      ({ files }) => `${files} file(s) behind a module boundary`,
    ),
    ...(secretFiles > 0
      ? [`${secretFiles} file(s) under the secret rules`]
      : []),
  ].join(", ");
  const count = violations.length + findings.length;
  const summary =
    count === 0
      ? `zotlit-check: ${parts}, no finding (${seconds} s).`
      : `zotlit-check: ${count} finding(s) in ${parts} (${seconds} s).${violations.length > 0 ? " Runtime zones: see docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md of ZotLit Repo." : ""}`;
  return { errors, summary, ok: count === 0 };
}
