import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtempDisposable,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Node, SourceFile } from "tsrs/ast";
import type { Checker } from "tsrs/sync";

import type { ZoneName } from "@zotlit/config/runtime-zones";
import { ZONES } from "@zotlit/config/runtime-zones";

import { applyDirectives, DIRECTIVE_RULE } from "./check-directives.ts";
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
import {
  Bindings,
  checkSecrets,
  fileBindings,
  SECRET_RULES,
} from "./secret-rules.ts";
import type { TsProgram } from "./ts-program.ts";
import { openSession } from "./ts-program.ts";
import {
  invalidGlobReason,
  listFiles,
  oxlintGlobMatcher,
} from "./workspace-files.ts";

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
  /** Globs from the check root, matched as oxlint matches `overrides[].files`, with the same fast-glob crate. */
  readonly files: readonly string[];
  /** Globs from the check root, matched as `files` is. */
  readonly excludeFiles?: readonly string[];
  readonly "secret-at-source"?: SecretAtSourceOptions | "off";
  readonly "secret-sink"?: SecretSinkOptions | "off";
}

/**
 * A rule that a repository configures in zotlit-check.config.ts. Its options
 * are closed over in the config that builds it.
 */
export interface ProgramRule {
  /** Shown as the `rule` of each finding and named by zotlit-check directives; non-empty, unique and not a built-in rule name. */
  readonly name: string;
  /** Globs from the check root, matched as `SecretScope.files` is; at least one. */
  readonly files: readonly string[];
  /** Globs from the check root, matched as `files` is; a file that matches one is skipped. */
  readonly excludeFiles?: readonly string[];
  /** Skips each file that matches `files` and that no value import from an `entries` file reaches. Both are globs from the check root; each entry glob must match a file. */
  readonly excludeUnbundled?: {
    readonly files: readonly string[];
    readonly entries: readonly string[];
  };
  /** Called once for each matching TypeScript file of the program (`files` and no `excludeFiles`), and each matching JavaScript file when `compilerOptions.allowJs` is on. A throw fails the run as a `ConfigError` (exit 2 from the bin). */
  readonly check: (file: RuleFile) => void;
}

/** The file that a `ProgramRule.check` receives. */
export interface RuleFile {
  /** The parsed TypeScript source file of this file. */
  readonly source: SourceFile;
  /** The checker of the program that holds this file. */
  readonly checker: Checker;
  /** The file's path from the check root, with "/" separators. */
  readonly path: string;
  /**
   * The name in the `effect` package that an expression denotes
   * ("Effect.logInfo", "Redacted.make"), following named, namespace and
   * renamed imports, re-exports and const aliases; undefined when no `effect`
   * name reaches it.
   */
  effectName(node: Node): string | undefined;
  /** Records a finding at `node` with `message`, under the rule's name. */
  report(node: Node, message: string): void;
}

export interface ZotlitCheckConfig {
  readonly zones?: readonly ZoneName[];
  /** Entry files, from the check root, each checked against its zone. */
  readonly builtRoots?: RuntimePlan["builtRoots"];
  /** Files that must not reach the modules a boundary forbids. */
  readonly boundaries?: readonly ModuleBoundary[];
  readonly secrets?: readonly SecretScope[];
  /** Rules that run in the main thread on the same program as the secret rules. */
  readonly rules?: readonly ProgramRule[];
  /** Globs, from the check root, that every rule skips, matched as `files` is and not as gitignore, unlike oxlint's ignorePatterns. Git-ignored files are always skipped. */
  readonly ignore?: readonly string[];
  /**
   * Compiler options for the program of the secret and program rules. Its
   * root files are the files matched by the secret scopes and the rules, so a
   * read through a parameter typed as the Worker env needs the generated
   * Worker types in `types`, such as "./.cloudflare/types/index.d.ts".
   */
  readonly compilerOptions?: Readonly<Record<string, unknown>>;
  /** Paths, from the check root, of the TypeScript content mapper packages that each program runs. */
  readonly contentMappers?: readonly string[];
}

export function defineConfig(config: ZotlitCheckConfig): ZotlitCheckConfig {
  return config;
}

/** A config that zotlit-check cannot run; its message names the file and the field. */
export class ConfigError extends Error {}

export async function loadConfig(path: string): Promise<ZotlitCheckConfig> {
  if (!existsSync(path))
    throw new ConfigError(
      `zotlit-check: ${path} does not exist. Write zotlit-check.config.ts in the root of the repository, or pass --config <file>.`,
    );
  let loaded: { readonly default?: unknown };
  try {
    loaded = (await import(pathToFileURL(path).href)) as typeof loaded;
  } catch (error) {
    throw new ConfigError(
      `zotlit-check: ${path} does not load: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateConfig(loaded.default, path);
}

const CONFIG_KEYS = new Set([
  "zones",
  "builtRoots",
  "boundaries",
  "secrets",
  "rules",
  "ignore",
  "compilerOptions",
  "contentMappers",
]);
const SCOPE_KEYS = new Set([
  "files",
  "excludeFiles",
  "secret-at-source",
  "secret-sink",
]);
const PROGRAM_RULE_KEYS = new Set([
  "name",
  "files",
  "excludeFiles",
  "excludeUnbundled",
  "check",
]);
const UNBUNDLED_KEYS = new Set(["files", "entries"]);
const SOURCE_FILE = /\.[cm]?[jt]sx?$/u;
const RULE_KEYS = {
  "secret-at-source": new Set(["allowedFiles", "envSecrets", "envPublic"]),
  "secret-sink": new Set(["allowedFiles", "names", "calls"]),
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The config, when its shape is one that zotlit-check runs; a ConfigError otherwise. */
export function validateConfig(
  value: unknown,
  path: string,
): ZotlitCheckConfig {
  const fail = (message: string): never => {
    throw new ConfigError(`zotlit-check: ${path}: ${message}`);
  };
  const unknownKeys = (
    record: Record<string, unknown>,
    known: ReadonlySet<string>,
    at: string,
  ) => {
    const extra = Object.keys(record).filter((key) => !known.has(key));
    if (extra.length > 0)
      fail(
        `${at} has the unknown key ${extra.join(", ")}; the keys are ${[...known].join(", ")}.`,
      );
  };
  if (!isRecord(value))
    return fail(
      "the default export must be the config object: export default defineConfig({ … }).",
    );
  unknownKeys(value, CONFIG_KEYS, "the config");
  const zoneNames = Object.keys(ZONES);
  const zone = (name: unknown, at: string) => {
    if (typeof name !== "string" || !zoneNames.includes(name))
      fail(
        `${at} is ${JSON.stringify(name)}; a zone is one of ${zoneNames.join(", ")}.`,
      );
  };
  const strings = (field: unknown, at: string) => {
    if (field !== undefined && !isStrings(field))
      fail(`${at} must be an array of strings.`);
  };
  const globs = (field: unknown, at: string) => {
    strings(field, at);
    if (!isStrings(field)) return;
    field.forEach((glob, i) => {
      const reason = invalidGlobReason(glob);
      if (reason !== undefined)
        fail(
          `${at}[${i}] is the invalid glob ${JSON.stringify(glob)}: ${reason}.`,
        );
    });
  };
  const array = (field: unknown, at: string): unknown[] => {
    if (field === undefined) return [];
    if (!Array.isArray(field)) return fail(`${at} must be an array.`);
    return field;
  };
  array(value.zones, "zones").forEach((name, i) => {
    zone(name, `zones[${i}]`);
  });
  array(value.builtRoots, "builtRoots").forEach((entry, i) => {
    if (!isRecord(entry))
      return fail(`builtRoots[${i}] must be { zone, files }.`);
    zone(entry.zone, `builtRoots[${i}].zone`);
    if (!isStrings(entry.files))
      fail(`builtRoots[${i}].files must be an array of strings.`);
  });
  array(value.boundaries, "boundaries").forEach((entry, i) => {
    if (!isRecord(entry))
      return fail(`boundaries[${i}] must be { scope, zone, forbid, rule }.`);
    zone(entry.zone, `boundaries[${i}].zone`);
    if (!isStrings(entry.scope) || !isStrings(entry.forbid))
      fail(`boundaries[${i}].scope and .forbid must be arrays of strings.`);
    globs(entry.scope, `boundaries[${i}].scope`);
    if (typeof entry.rule !== "string")
      fail(`boundaries[${i}].rule must be a string.`);
  });
  const ruleNames = new Map<string, number>();
  array(value.rules, "rules").forEach((entry, i) => {
    const at = `rules[${i}]`;
    if (!isRecord(entry)) return fail(`${at} must be an object.`);
    unknownKeys(entry, PROGRAM_RULE_KEYS, at);
    const name = entry.name;
    if (typeof name !== "string" || name === "")
      return fail(`${at}.name must be a non-empty string.`);
    if (name === DIRECTIVE_RULE || SECRET_RULES.some((rule) => rule === name))
      fail(`${at}.name is "${name}", the name of a built-in rule.`);
    const first = ruleNames.get(name);
    if (first !== undefined)
      fail(`${at}.name is "${name}", the name of rules[${first}].`);
    ruleNames.set(name, i);
    const fields = entry.files;
    if (!isStrings(fields))
      return fail(`${at}.files must be an array of globs.`);
    if (fields.length === 0)
      fail(`${at}.files must be a non-empty array of globs.`);
    globs(fields, `${at}.files`);
    globs(entry.excludeFiles, `${at}.excludeFiles`);
    const unbundled = entry.excludeUnbundled;
    if (unbundled !== undefined) {
      const inner = `${at}.excludeUnbundled`;
      if (!isRecord(unbundled)) return fail(`${inner} must be an object.`);
      unknownKeys(unbundled, UNBUNDLED_KEYS, inner);
      for (const key of UNBUNDLED_KEYS) {
        if (!isStrings(unbundled[key]))
          fail(`${inner}.${key} must be an array of globs.`);
        globs(unbundled[key], `${inner}.${key}`);
      }
    }
    if (typeof entry.check !== "function")
      fail(`${at}.check must be a function.`);
  });
  array(value.secrets, "secrets").forEach((scope, i) => {
    const at = `secrets[${i}]`;
    if (!isRecord(scope)) return fail(`${at} must be an object.`);
    unknownKeys(scope, SCOPE_KEYS, at);
    if (!isStrings(scope.files)) fail(`${at}.files must be an array of globs.`);
    globs(scope.files, `${at}.files`);
    globs(scope.excludeFiles, `${at}.excludeFiles`);
    for (const rule of SECRET_RULES) {
      const options = scope[rule];
      if (options === undefined || options === "off") continue;
      if (!isRecord(options))
        return fail(`${at}["${rule}"] must be an options object or "off".`);
      unknownKeys(options, RULE_KEYS[rule], `${at}["${rule}"]`);
      for (const [key, field] of Object.entries(options))
        strings(field, `${at}["${rule}"].${key}`);
    }
  });
  globs(value.ignore, "ignore");
  strings(value.contentMappers, "contentMappers");
  if (value.compilerOptions !== undefined && !isRecord(value.compilerOptions))
    fail("compilerOptions must be an object.");
  return value;
}

export interface CheckResult {
  readonly runtime: RuntimeResult;
  readonly secretFileCount: number;
  readonly programFileCount: number;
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

export function secretRulesOf(
  files: readonly string[],
  scopes: readonly SecretScope[],
  ignore: readonly string[] = [],
): Map<string, SecretRules> {
  const result = new Map<string, SecretRules>();
  const ignored = oxlintGlobMatcher(ignore);
  const matchers = scopes.map((scope) => ({
    scope,
    inFiles: oxlintGlobMatcher(scope.files),
    excluded: oxlintGlobMatcher(scope.excludeFiles ?? []),
  }));
  for (const file of files) {
    if (ignored(file)) continue;
    let atSource: SecretAtSourceOptions | "off" | undefined;
    let sink: SecretSinkOptions | "off" | undefined;
    for (const { scope, inFiles, excluded } of matchers) {
      if (!inFiles(file) || excluded(file)) continue;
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

/** The worker count that --workers or ZOTLIT_CHECK_WORKERS gives, a positive integer. */
export function parseWorkers(
  value: string | undefined,
  from: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/u.test(value))
    throw new ConfigError(
      `zotlit-check: ${from} is ${JSON.stringify(value)}; give the number of workers, a whole number from 1.`,
    );
  return Number(value);
}

function programRulesOf(
  files: readonly string[],
  rules: readonly ProgramRule[],
  ignore: readonly string[] = [],
): Map<string, ProgramRule[]> {
  const result = new Map<string, ProgramRule[]>();
  const ignored = oxlintGlobMatcher(ignore);
  const matchers = rules.map((rule) => ({
    rule,
    inFiles: oxlintGlobMatcher(rule.files),
    excluded: oxlintGlobMatcher(rule.excludeFiles ?? []),
  }));
  for (const file of files) {
    if (!SOURCE_FILE.test(file) || ignored(file)) continue;
    for (const { rule, inFiles, excluded } of matchers) {
      if (!inFiles(file) || excluded(file)) continue;
      const list = result.get(file);
      if (list) list.push(rule);
      else result.set(file, [rule]);
    }
  }
  return result;
}

function unbundledFilesOf(
  { name, excludeUnbundled }: ProgramRule,
  {
    root,
    files,
    program,
  }: {
    readonly root: string;
    readonly files: readonly string[];
    readonly program: TsProgram;
  },
): ReadonlySet<string> {
  if (!excludeUnbundled) return new Set();
  const entries = excludeUnbundled.entries.flatMap((glob) => {
    const found = files.filter(oxlintGlobMatcher([glob]));
    if (found.length === 0)
      throw new ConfigError(
        `zotlit-check: rule "${name}": the entry ${JSON.stringify(glob)} of excludeUnbundled matches no file.`,
      );
    return found.map((file) => resolve(root, file));
  });
  const bundled = program.valueClosure(entries);
  return new Set(
    files
      .filter(oxlintGlobMatcher(excludeUnbundled.files))
      .filter((file) => !bundled.has(resolve(root, file))),
  );
}

export interface RunOptions {
  /** The number of runtime check workers; by default it follows the cores and the memory. */
  readonly workers?: number;
  /** The config file, which the rules skip. */
  readonly configFile?: string;
}

/** Runs the runtime check in workers while the secret and program rules run here. */
export async function runCheck(
  root: string,
  config: ZotlitCheckConfig,
  { workers, configFile }: RunOptions = {},
): Promise<CheckResult> {
  const [runtime, secrets] = await Promise.all([
    runtimeCheck(
      root,
      {
        zones: config.zones,
        builtRoots: config.builtRoots,
        boundaries: config.boundaries,
        contentMappers: config.contentMappers,
      },
      workers,
    ),
    Promise.resolve().then(() => checkSecretRules(root, config, configFile)),
  ]);
  return { runtime, ...secrets };
}

function checkSecretRules(
  root: string,
  config: ZotlitCheckConfig,
  configFile: string | undefined,
): Pick<CheckResult, "secretFileCount" | "programFileCount" | "findings"> {
  const own =
    configFile === undefined
      ? undefined
      : relative(root, resolve(root, configFile)).split(sep).join("/");
  return checkFiles(
    root,
    config,
    listFiles(root).filter((file) => file !== own),
  );
}

function checkFiles(
  root: string,
  config: ZotlitCheckConfig,
  listed: readonly string[],
): Pick<CheckResult, "secretFileCount" | "programFileCount" | "findings"> {
  const rules = secretRulesOf(listed, config.secrets ?? [], config.ignore);
  const programRules = programRulesOf(
    listed,
    config.rules ?? [],
    config.ignore,
  );
  const roots = [...new Set([...rules.keys(), ...programRules.keys()])];
  const findings: Finding[] = [];
  let programFileCount = 0;
  if (roots.length > 0) {
    const files = roots.map((file) => resolve(root, file));
    using session = openSession(root, config.contentMappers);
    using program = session.program(files, {
      ...SECRET_OPTIONS,
      ...config.compilerOptions,
    });
    const missing = program.missingTypes();
    if (missing.length > 0)
      throw new ConfigError(
        `zotlit-check: compilerOptions.types names ${missing.map((name) => JSON.stringify(name)).join(", ")}, which does not resolve. Generate the Worker types first (such as cf workers types), or remove the entry.`,
      );
    const bindings = new Bindings(program);
    const known = new Set<string>([
      ...SECRET_RULES,
      ...(config.rules ?? []).map(({ name }) => name),
    ]);
    const unbundled = new Map(
      (config.rules ?? []).map((rule) => [
        rule,
        unbundledFilesOf(rule, { root, files: listed, program }),
      ]),
    );
    for (const file of roots) {
      const path = resolve(root, file);
      const source = program.sourceFile(path);
      if (!source) continue;
      const found: Finding[] = [];
      const secretRules = rules.get(file);
      if (secretRules)
        found.push(
          ...checkSecrets(source, bindings, { rules: secretRules, root }),
        );
      const matched = (programRules.get(file) ?? []).filter(
        (rule) => !unbundled.get(rule)!.has(file),
      );
      if (matched.length > 0) programFileCount += 1;
      if (matched.length > 0) {
        const names = fileBindings(source, bindings);
        for (const rule of matched) {
          const ruleFile: RuleFile = {
            source,
            checker: program.checker,
            path: file,
            effectName: (node: Node) => names.effectName(node),
            report: (node: Node, message: string) => {
              const pos = node.getStart(source);
              const { line, character } =
                source.getLineAndCharacterOfPosition(pos);
              found.push({
                file: path,
                pos,
                line: line + 1,
                column: character + 1,
                rule: rule.name,
                message,
              });
            },
          };
          try {
            rule.check(ruleFile);
          } catch (error) {
            throw new ConfigError(
              `zotlit-check: rule "${rule.name}" failed on ${file}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
      findings.push(...applyDirectives(source, found, known));
    }
  }
  return {
    secretFileCount: rules.size,
    programFileCount,
    findings,
  };
}

function workspaceNodeModules(): string | undefined {
  for (let dir = resolve(process.cwd()); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) {
      const modules = join(dir, "node_modules");
      return existsSync(modules) ? modules : undefined;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** Runs one program rule over files in a temporary directory and returns its findings. In a pnpm workspace the directory links the workspace's node_modules, so imports such as `effect` resolve. */
export async function checkRule(
  rule: ProgramRule,
  {
    files,
    compilerOptions,
  }: {
    readonly files: Readonly<Record<string, string>>;
    readonly compilerOptions?: Readonly<Record<string, unknown>>;
  },
): Promise<readonly Finding[]> {
  await using dir = await mkdtempDisposable(
    join(tmpdir(), "zotlit-check-rule-"),
  );
  const root = await realpath(dir.path);
  const modules = workspaceNodeModules();
  if (modules) await symlink(modules, join(root, "node_modules"), "dir");
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
  return checkFiles(
    root,
    {
      rules: [rule],
      ...(compilerOptions === undefined ? {} : { compilerOptions }),
    },
    Object.keys(files),
  ).findings;
}

/** The report of a run, as the bin prints it, and whether it passes. */
export function formatResult(
  root: string,
  { runtime, secretFileCount, programFileCount, findings }: CheckResult,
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
    ...(programFileCount > 0
      ? [`${programFileCount} file(s) under the program rules`]
      : []),
  ].join(", ");
  const count = violations.length + findings.length;
  const summary =
    count === 0
      ? `zotlit-check: ${parts}, no finding (${seconds} s).`
      : `zotlit-check: ${count} finding(s) in ${parts} (${seconds} s).${violations.length > 0 ? " Move each file to a folder of the zone that it needs, or take the capability from a service that the host provides." : ""}`;
  return { errors, summary, ok: count === 0 };
}
