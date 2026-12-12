import { execFile } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parse } from "yaml";

import { regex } from "@zotlit/config/regex";
import type {
  Capability,
  FileZone,
  PackageZones,
  ZoneName,
} from "@zotlit/config/runtime-zones";
import {
  packageZones,
  TEST_SUPPORT,
  ZONES,
  zoneOfPath,
} from "@zotlit/config/runtime-zones";

import { PLATFORM_MODULES } from "./runtime-table.ts";

const CAPABILITY_NAMES: Record<Capability, string> = {
  dom: "the DOM",
  obsidian: "the obsidian module",
  node: "Node",
  electron: "Electron",
};

export type { ZoneName };

export interface Violation {
  readonly file: string;
  readonly rule: string;
  readonly chain: readonly string[];
}

export interface ZoneReport {
  readonly zone: ZoneName;
  readonly files: number;
  readonly violations: readonly Violation[];
}

const DIAGNOSTIC = regex(
  "^(?<file>.+)\\((?<line>\\d+),(?<column>\\d+)\\): error (?<code>TS\\d+): (?<message>.*)$",
);
const EDGE = regex(
  "^\\s+(?:Imported|Referenced|Type library referenced) via (?:\"[^\"]*\"|'[^']*') from file '(?<from>[^']+)'",
);
const QUOTED = regex("'(?<name>[^']+)'");
const RESOLVING = regex(
  "^======== Resolving module '(?<name>[^']+)' from '(?<from>[^']+)'\\. ========$",
);
const MODULE_NOT_FOUND = new Set(["TS2307", "TS2792", "TS2882", "TS7016"]);
const AUGMENTATION_NOT_FOUND = "TS2664";
const CODE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
]);

function followable(name: string): boolean {
  if (name.includes("?") || name.startsWith("virtual:")) return false;
  const last = name.split("/").at(-1) ?? "";
  const dot = last.lastIndexOf(".");
  return dot <= 0 || CODE_EXTENSIONS.has(last.slice(dot + 1));
}

interface Workspace {
  readonly packages: readonly (PackageZones & { readonly dir: string })[];
}

function readWorkspace(workspaceRoot: string): Workspace {
  const manifest = parse(
    readFileSync(join(workspaceRoot, "pnpm-workspace.yaml"), "utf8"),
  ) as { packages?: string[] };
  const packages = (manifest.packages ?? [])
    .flatMap((pattern) =>
      globSync(`${pattern}/package.json`, { cwd: workspaceRoot }),
    )
    .map((file) => {
      const pkg = JSON.parse(
        readFileSync(join(workspaceRoot, file), "utf8"),
      ) as {
        zotlit?: { layer?: FileZone; layers?: Record<string, FileZone> };
      };
      return {
        dir: dirname(resolve(workspaceRoot, file)),
        ...packageZones(pkg),
      };
    })
    .toSorted((a, b) => b.dir.length - a.dir.length);
  return { packages };
}

function zoneOf(
  workspace: Workspace,
  file: string,
): FileZone | "none" | undefined {
  if (file.includes(`${sep}node_modules${sep}`)) return undefined;
  if (file.endsWith(".json")) return undefined;
  const pkg = workspace.packages.find(({ dir }) => file.startsWith(dir + sep));
  if (!pkg) return undefined;
  return zoneOfPath(pkg, relative(pkg.dir, file).split(sep).join("/"));
}

function platformModule(file: string): string | undefined {
  const parts = file.split(sep);
  const at = parts.lastIndexOf("node_modules");
  if (at < 0) return undefined;
  const first = parts[at + 1] ?? "";
  const name = first.startsWith("@") ? `${first}/${parts[at + 2]}` : first;
  return name in PLATFORM_MODULES ? name : undefined;
}

function platformSpecifier(specifier: string): string | undefined {
  return Object.keys(PLATFORM_MODULES).find(
    (name) => specifier === name || specifier.startsWith(`${name}/`),
  );
}

function zoneFiles(workspace: Workspace, zone: ZoneName): string[] {
  return workspace.packages
    .flatMap((pkg) =>
      globSync("src/**/*.{ts,tsx}", { cwd: pkg.dir }).map((file) =>
        join(pkg.dir, file),
      ),
    )
    .filter((file) => zoneOf(workspace, file) === zone)
    .toSorted();
}

function missing(zone: ZoneName, needs: readonly Capability[]): Capability[] {
  const has: readonly Capability[] = ZONES[zone].capabilities;
  return needs.filter((capability) => !has.includes(capability));
}

function absentRule(zone: ZoneName, absent: readonly Capability[]): string {
  const { title, runsIn } = ZONES[zone];
  const names = absent.map((capability) => CAPABILITY_NAMES[capability]);
  const article = /^[aeiou]/i.test(title) ? "An" : "A";
  return `${article} ${title} file loads in ${runsIn}, where ${names.join(" and ")} ${names.length > 1 ? "are" : "is"} absent`;
}

const tsc = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin/tsc",
);

function explainProgram(
  workspaceRoot: string,
  project: string,
  flag = "--explainFiles",
): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      process.execPath,
      [tsc, "-p", project, flag, "--pretty", "false"],
      { cwd: workspaceRoot, maxBuffer: 1 << 30 },
      (error, stdout, stderr) => {
        if (error && !stdout) fail(new Error(stderr || error.message));
        else done(stdout);
      },
    );
  });
}

interface Program {
  readonly importers: Map<string, Set<string>>;
  readonly diagnostics: {
    file: string;
    line: string;
    code: string;
    message: string;
  }[];
}

function readProgram(workspaceRoot: string, output: string): Program {
  const importers = new Map<string, Set<string>>();
  const diagnostics: Program["diagnostics"] = [];
  let current: string | undefined;
  for (const line of output.split("\n")) {
    const diagnostic = DIAGNOSTIC.exec(line);
    if (diagnostic) {
      const { file, line: at, code, message } = diagnostic.groups;
      diagnostics.push({
        file: resolve(workspaceRoot, file),
        line: at,
        code,
        message,
      });
      current = undefined;
    } else if (line && !/^\s/.test(line)) {
      current = resolve(workspaceRoot, line.trim());
      if (!importers.has(current)) importers.set(current, new Set());
    } else if (current) {
      const edge = EDGE.exec(line);
      if (edge)
        importers.get(current)?.add(resolve(workspaceRoot, edge.groups.from));
    }
  }
  return { importers, diagnostics };
}

interface Closure {
  readonly workspace: Workspace;
  readonly roots: readonly string[];
  readonly followsTestSupport: boolean;
}

export function checkZone(
  workspaceRoot: string,
  zone: ZoneName,
): Promise<ZoneReport> {
  const workspace = readWorkspace(workspaceRoot);
  return checkClosure(workspaceRoot, zone, {
    workspace,
    roots: zoneFiles(workspace, zone),
    followsTestSupport: false,
  });
}

export function checkRoot(
  workspaceRoot: string,
  zone: ZoneName,
  files: readonly string[],
): Promise<ZoneReport> {
  return checkClosure(workspaceRoot, zone, {
    workspace: readWorkspace(workspaceRoot),
    roots: files.map((file) => resolve(workspaceRoot, file)),
    followsTestSupport: true,
  });
}

/** The workspace files, from the workspace root with "/" between the parts, that the program of `roots` in a zone loads. */
export async function moduleFiles(
  workspaceRoot: string,
  zone: ZoneName,
  roots: readonly string[],
): Promise<string[]> {
  const { importers } = await zoneProgram(workspaceRoot, zone, roots);
  return [...importers.keys()]
    .filter((file) => !file.includes(`${sep}node_modules${sep}`))
    .map((file) => relative(workspaceRoot, file).split(sep).join("/"))
    .toSorted();
}

async function zoneProgram(
  workspaceRoot: string,
  zone: ZoneName,
  roots: readonly string[],
): Promise<Program> {
  await using dir = await mkdtempDisposable(join(tmpdir(), "zt-runtime-zone-"));
  const project = join(dir.path, "tsconfig.json");
  await writeFile(
    project,
    JSON.stringify({
      compilerOptions: {
        target: "es2025",
        lib: ZONES[zone].lib,
        module: "esnext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        types: [],
      },
      files: roots,
    }),
  );
  return readProgram(
    workspaceRoot,
    await explainProgram(workspaceRoot, project),
  );
}

async function checkClosure(
  workspaceRoot: string,
  zone: ZoneName,
  { workspace, roots, followsTestSupport }: Closure,
): Promise<ZoneReport> {
  if (roots.length === 0) return { zone, files: 0, violations: [] };

  const program = await zoneProgram(workspaceRoot, zone, roots);

  const imports = new Map<string, Set<string>>();
  for (const [file, from] of program.importers)
    for (const importer of from) {
      if (!imports.has(importer)) imports.set(importer, new Set());
      imports.get(importer)?.add(file);
    }

  const platformRule = (name: string): string | undefined => {
    const absent = missing(zone, [PLATFORM_MODULES[name]!]);
    return absent.length > 0 ? `${absentRule(zone, absent)}.` : undefined;
  };

  const targets = new Map<string, { label: string; rule: string }>();
  for (const file of program.importers.keys()) {
    const name = platformModule(file);
    if (name) {
      const rule = platformRule(name);
      if (rule) targets.set(file, { label: name, rule });
      continue;
    }
    const target = zoneOf(workspace, file);
    if (!target) continue;
    if (target === "none") {
      targets.set(file, {
        label: relative(workspaceRoot, file),
        rule: `${relative(workspaceRoot, file)} has no zone, so the check cannot tell where it loads. State the zone of its package or folder.`,
      });
      continue;
    }
    if (target === "test-support") {
      if (followsTestSupport) continue;
      targets.set(file, {
        label: relative(workspaceRoot, file),
        rule: `Plugin code loads no test support; ${relative(workspaceRoot, file)} is test support.`,
      });
      continue;
    }
    const absent = missing(zone, ZONES[target].capabilities);
    if (absent.length > 0)
      targets.set(file, {
        label: relative(workspaceRoot, file),
        rule: `${absentRule(zone, absent)}; ${relative(workspaceRoot, file)} is in the ${ZONES[target].title} zone.`,
      });
  }

  const parent = new Map<string, string | undefined>();
  const queue = roots.filter((file) => program.importers.has(file));
  for (const file of queue) parent.set(file, undefined);
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]!;
    if (targets.has(file)) continue;
    for (const next of [...(imports.get(file) ?? [])].toSorted()) {
      if (parent.has(next)) continue;
      parent.set(next, file);
      queue.push(next);
    }
  }
  const chainTo = (file: string): string[] => {
    const chain: string[] = [];
    for (let at: string | undefined = file; at; at = parent.get(at))
      chain.unshift(targets.get(at)?.label ?? relative(workspaceRoot, at));
    return chain;
  };

  const violations: Violation[] = [];
  const report = (chain: readonly string[], rule: string) =>
    violations.push({ file: chain[0]!, rule, chain });

  for (const file of queue) {
    const target = targets.get(file);
    if (!target) continue;
    const importers = [...(program.importers.get(file) ?? [])]
      .filter((importer) => parent.has(importer) && !targets.has(importer))
      .toSorted();
    if (parent.get(file) === undefined || importers.length === 0)
      report(chainTo(file), target.rule);
    else
      for (const importer of importers)
        report([...chainTo(importer), target.label], target.rule);
  }

  const { title, typeCheck } = ZONES[zone];
  for (const { file, line, code, message } of program.diagnostics) {
    if (!parent.has(file) || targets.has(file)) continue;
    const at = `${relative(workspaceRoot, file)}:${line}`;
    const name = QUOTED.exec(message)?.groups.name ?? "";
    const platform = platformSpecifier(name);
    const augmentation = code === AUGMENTATION_NOT_FOUND;
    if (platform && (augmentation || MODULE_NOT_FOUND.has(code))) {
      const rule = platformRule(platform);
      if (rule) report([...chainTo(file), name], rule);
    } else if (augmentation) {
      report(
        chainTo(file),
        `A module augmentation names "${name}", which the ${title} zone program does not load, so the check cannot follow it (${at}).`,
      );
    } else if (MODULE_NOT_FOUND.has(code) && followable(name)) {
      report(
        chainTo(file),
        `The check cannot resolve "${name}", so it cannot follow it (${at}). Import it by a relative path or a package subpath import.`,
      );
    } else if (typeCheck) {
      report(
        chainTo(file),
        `${absentRule(zone, ["dom"])}: ${at} ${code} ${message}`,
      );
    }
  }

  return { zone, files: roots.length, violations };
}

/**
 * A set of plugin files that must not reach some modules through any chain of
 * imports, such as a read-only view and the modules that write to Zotero.
 */
export interface ModuleBoundary {
  /** Globs from the workspace root; test support in them is left out. */
  readonly scope: readonly string[];
  /** The zone whose program resolves the imports. */
  readonly zone: ZoneName;
  /** Paths from the workspace root (a folder ends with "/") or bare specifiers such as "node:sqlite". */
  readonly forbid: readonly string[];
  readonly rule: string;
}

export interface BoundaryReport {
  readonly files: number;
  readonly violations: readonly Violation[];
}

export async function checkBoundary(
  workspaceRoot: string,
  { scope, zone, forbid, rule }: ModuleBoundary,
): Promise<BoundaryReport> {
  const roots = scope
    .flatMap((pattern) => globSync(pattern, { cwd: workspaceRoot }))
    .filter((file) => !TEST_SUPPORT.test(file.split(sep).join("/")))
    .map((file) => resolve(workspaceRoot, file))
    .toSorted();
  if (roots.length === 0) return { files: 0, violations: [] };
  const paths = forbid.filter((entry) => entry.includes("/"));
  const specifiers = forbid.filter((entry) => !entry.includes("/"));
  const forbidden = (file: string): string | undefined => {
    const at = relative(workspaceRoot, file).split(sep).join("/");
    return paths.find((path) =>
      path.endsWith("/") ? at.includes(path) : at.endsWith(path),
    );
  };

  await using dir = await mkdtempDisposable(join(tmpdir(), "zt-boundary-"));
  const project = join(dir.path, "tsconfig.json");
  await writeFile(
    project,
    JSON.stringify({
      compilerOptions: {
        target: "es2025",
        lib: ZONES[zone].lib,
        module: "esnext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        types: [],
      },
      files: roots,
    }),
  );
  const program = readProgram(
    workspaceRoot,
    await explainProgram(workspaceRoot, project),
  );
  const imports = new Map<string, Set<string>>();
  for (const [file, from] of program.importers)
    for (const importer of from) {
      if (!imports.has(importer)) imports.set(importer, new Set());
      imports.get(importer)?.add(file);
    }

  const parent = new Map<string, string | undefined>();
  const queue = roots.filter((file) => program.importers.has(file));
  for (const file of queue) parent.set(file, undefined);
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]!;
    // A declaration file of a dependency names the whole Node API; only an
    // import from workspace code counts.
    if (forbidden(file) || file.includes(`${sep}node_modules${sep}`)) continue;
    for (const next of [...(imports.get(file) ?? [])].toSorted()) {
      if (parent.has(next)) continue;
      parent.set(next, file);
      queue.push(next);
    }
  }
  const chainTo = (file: string): string[] => {
    const chain: string[] = [];
    for (let at: string | undefined = file; at; at = parent.get(at))
      chain.unshift(relative(workspaceRoot, at));
    return chain;
  };

  const violations: Violation[] = [];
  const report = (chain: readonly string[]) =>
    violations.push({ file: chain[0]!, rule, chain });
  for (const file of queue) if (forbidden(file)) report(chainTo(file));
  // A built-in module such as node:sqlite resolves to an ambient declaration,
  // which the file list does not name, so read what the resolver was asked.
  const named = (name: string) =>
    specifiers.some(
      (specifier) => name === specifier || name.startsWith(`${specifier}/`),
    );
  if (specifiers.length > 0) {
    const trace = await explainProgram(
      workspaceRoot,
      project,
      "--traceResolution",
    );
    for (const line of trace.split("\n")) {
      const asked = RESOLVING.exec(line);
      if (!asked) continue;
      const { name, from } = asked.groups;
      const file = resolve(workspaceRoot, from);
      if (
        parent.has(file) &&
        !file.includes(`${sep}node_modules${sep}`) &&
        named(name)
      )
        report([...chainTo(file), name]);
    }
  }
  return { files: roots.length, violations };
}
