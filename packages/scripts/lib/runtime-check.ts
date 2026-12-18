import { globSync, readFileSync } from "node:fs";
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
  PLATFORM_MODULES,
  TEST_SUPPORT,
  ZONES,
  zoneOfPath,
} from "@zotlit/config/runtime-zones";

import type { TsProgram, TsSession } from "./ts-program.ts";
import { withSession } from "./ts-program.ts";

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

const QUOTED = regex("'(?<name>[^']+)'");
const MODULE_NOT_FOUND = new Set([2307, 2792, 2882, 7016]);
const AUGMENTATION_NOT_FOUND = 2664;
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

interface Closure {
  readonly workspace: Workspace;
  readonly roots: readonly string[];
  readonly followsTestSupport: boolean;
}

/** The checks of one run. Each set of compiler options gets one program, which the checks that share it read. */
export interface RuntimePlan {
  /** Each zone whose files the check takes as roots. */
  readonly zones?: readonly ZoneName[];
  /** Built roots, from the workspace root, whose closures may include test support. */
  readonly roots?: readonly {
    readonly zone: ZoneName;
    readonly files: readonly string[];
  }[];
  readonly boundaries?: readonly ModuleBoundary[];
}

export interface RuntimeResult {
  readonly zones: readonly ZoneReport[];
  readonly roots: readonly ZoneReport[];
  readonly boundaries: readonly BoundaryReport[];
}

export function checkZone(
  workspaceRoot: string,
  zone: ZoneName,
  session?: TsSession,
): ZoneReport {
  return runtimeCheck(workspaceRoot, { zones: [zone] }, session).zones[0]!;
}

export function checkRoot(
  workspaceRoot: string,
  zone: ZoneName,
  files: readonly string[],
): ZoneReport {
  return runtimeCheck(workspaceRoot, { roots: [{ zone, files }] }).roots[0]!;
}

export function checkBoundary(
  workspaceRoot: string,
  boundary: ModuleBoundary,
  session?: TsSession,
): BoundaryReport {
  return runtimeCheck(workspaceRoot, { boundaries: [boundary] }, session)
    .boundaries[0]!;
}

export function runtimeCheck(
  workspaceRoot: string,
  plan: RuntimePlan,
  session?: TsSession,
): RuntimeResult {
  // Only zones read the package manifests; a boundary needs none.
  const workspace: Workspace =
    (plan.zones?.length ?? 0) + (plan.roots?.length ?? 0) > 0
      ? readWorkspace(workspaceRoot)
      : { packages: [] };
  const zones = (plan.zones ?? []).map((zone) => ({
    zone,
    closure: {
      workspace,
      roots: zoneFiles(workspace, zone),
      followsTestSupport: false,
    },
  }));
  const roots = (plan.roots ?? []).map(({ zone, files }) => ({
    zone,
    closure: {
      workspace,
      roots: files.map((file) => resolve(workspaceRoot, file)),
      followsTestSupport: true,
    },
  }));
  const boundaries = (plan.boundaries ?? []).map((boundary) => ({
    boundary,
    roots: boundaryRoots(workspaceRoot, boundary),
  }));
  const wanted = [
    ...[...zones, ...roots].map(({ zone, closure }) => ({
      zone,
      roots: closure.roots,
    })),
    ...boundaries.map(({ boundary, roots: files }) => ({
      zone: boundary.zone,
      roots: files,
    })),
  ].filter(({ roots: files }) => files.length > 0);
  if (wanted.length === 0)
    return {
      zones: zones.map(({ zone }) => ({ zone, files: 0, violations: [] })),
      roots: roots.map(({ zone }) => ({ zone, files: 0, violations: [] })),
      boundaries: boundaries.map(() => ({ files: 0, violations: [] })),
    };
  return withSession(workspaceRoot, session, (open) => {
    const programs = new Map<string, TsProgram>();
    try {
      const key = (zone: ZoneName) => JSON.stringify(ZONES[zone].lib);
      const rootsOf = Map.groupBy(wanted, ({ zone }) => key(zone));
      const programOf = (zone: ZoneName) => {
        let program = programs.get(key(zone));
        if (!program) {
          const files = [
            ...new Set(
              (rootsOf.get(key(zone)) ?? []).flatMap(({ roots: r }) => r),
            ),
          ].toSorted();
          program = zoneProgram(open, zone, files);
          programs.set(key(zone), program);
        }
        return program;
      };
      const closureReport = ({
        zone,
        closure,
      }: {
        zone: ZoneName;
        closure: Closure;
      }): ZoneReport =>
        closure.roots.length === 0
          ? { zone, files: 0, violations: [] }
          : {
              zone,
              files: closure.roots.length,
              violations: closureViolations(workspaceRoot, programOf(zone), {
                ...closure,
                zone,
              }),
            };
      return {
        boundaries: boundaries.map(({ boundary, roots: files }) =>
          files.length === 0
            ? { files: 0, violations: [] }
            : {
                files: files.length,
                violations: boundaryViolations(
                  workspaceRoot,
                  programOf(boundary.zone),
                  { boundary, roots: files },
                ),
              },
        ),
        zones: zones.map(closureReport),
        roots: roots.map(closureReport),
      };
    } finally {
      for (const program of programs.values()) program[Symbol.dispose]();
    }
  });
}

/** The workspace files, from the workspace root with "/" between the parts, that the program of `roots` in a zone loads. */
export function moduleFiles(
  workspaceRoot: string,
  zone: ZoneName,
  roots: readonly string[],
): string[] {
  return withSession(workspaceRoot, undefined, (open) => {
    using program = zoneProgram(open, zone, roots);
    return [...program.files]
      .filter((file) => !file.includes(`${sep}node_modules${sep}`))
      .map((file) => relative(workspaceRoot, file).split(sep).join("/"))
      .toSorted();
  });
}

function zoneProgram(
  session: TsSession,
  zone: ZoneName,
  roots: readonly string[],
): TsProgram {
  return session.program(roots, {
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
  });
}

/**
 * Walks the imports of `roots` breadth first, in path order, and stops at
 * each file where `stop` holds. Each reached file maps to the file whose
 * import reached it first (a root maps to undefined).
 */
function walk(
  program: TsProgram,
  roots: readonly string[],
  stop: (file: string) => boolean,
): { queue: string[]; parent: Map<string, string | undefined> } {
  const parent = new Map<string, string | undefined>();
  const queue = roots.filter((file) => program.files.has(file));
  for (const file of queue) parent.set(file, undefined);
  let loaded = 0;
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]!;
    if (stop(file)) continue;
    if (i >= loaded) {
      program.loadEdges(queue.slice(i).filter((next) => !stop(next)));
      loaded = queue.length;
    }
    for (const next of program.edges(file).resolved.toSorted()) {
      if (parent.has(next)) continue;
      parent.set(next, file);
      queue.push(next);
    }
  }
  return { queue, parent };
}

function closureViolations(
  workspaceRoot: string,
  program: TsProgram,
  {
    zone,
    workspace,
    roots,
    followsTestSupport,
  }: Closure & { readonly zone: ZoneName },
): Violation[] {
  const platformRule = (name: string): string | undefined => {
    const absent = missing(zone, [PLATFORM_MODULES[name]!]);
    return absent.length > 0 ? `${absentRule(zone, absent)}.` : undefined;
  };

  const targets = new Map<
    string,
    { label: string; rule: string } | undefined
  >();
  const targetOf = (file: string) => {
    if (!targets.has(file)) targets.set(file, findTarget(file));
    return targets.get(file);
  };
  const findTarget = (
    file: string,
  ): { label: string; rule: string } | undefined => {
    const name = platformModule(file);
    if (name) {
      const rule = platformRule(name);
      return rule ? { label: name, rule } : undefined;
    }
    const target = zoneOf(workspace, file);
    if (!target) return undefined;
    const label = relative(workspaceRoot, file);
    if (target === "none")
      return {
        label,
        rule: `${label} has no zone, so the check cannot tell where it loads. State the zone of its package or folder.`,
      };
    if (target === "test-support")
      return followsTestSupport
        ? undefined
        : {
            label,
            rule: `Plugin code loads no test support; ${label} is test support.`,
          };
    const absent = missing(zone, ZONES[target].capabilities);
    return absent.length > 0
      ? {
          label,
          rule: `${absentRule(zone, absent)}; ${label} is in the ${ZONES[target].title} zone.`,
        }
      : undefined;
  };

  const { queue, parent } = walk(program, roots, (file) =>
    Boolean(targetOf(file)),
  );
  const importers = new Map<string, string[]>();
  for (const file of queue) {
    if (targetOf(file)) continue;
    for (const next of program.edges(file).resolved) {
      const list = importers.get(next) ?? [];
      list.push(file);
      importers.set(next, list);
    }
  }
  const chainTo = (file: string): string[] => {
    const chain: string[] = [];
    for (let at: string | undefined = file; at; at = parent.get(at))
      chain.unshift(targetOf(at)?.label ?? relative(workspaceRoot, at));
    return chain;
  };

  const violations: Violation[] = [];
  const report = (chain: readonly string[], rule: string) =>
    violations.push({ file: chain[0]!, rule, chain });

  for (const file of queue) {
    const target = targetOf(file);
    if (!target) continue;
    const from = (importers.get(file) ?? []).toSorted();
    if (parent.get(file) === undefined || from.length === 0)
      report(chainTo(file), target.rule);
    else
      for (const importer of from)
        report([...chainTo(importer), target.label], target.rule);
  }

  const { title, typeCheck } = ZONES[zone];
  const checked = queue.filter((file) => !targetOf(file));
  for (const { file, line, code, message } of program.errors(checked)) {
    if (!parent.has(file) || targetOf(file)) continue;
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
        `${absentRule(zone, ["dom"])}: ${at} TS${code} ${message}`,
      );
    }
  }
  return violations;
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

function boundaryRoots(
  workspaceRoot: string,
  { scope }: ModuleBoundary,
): string[] {
  return scope
    .flatMap((pattern) => globSync(pattern, { cwd: workspaceRoot }))
    .filter((file) => !TEST_SUPPORT.test(file.split(sep).join("/")))
    .map((file) => resolve(workspaceRoot, file))
    .toSorted();
}

function boundaryViolations(
  workspaceRoot: string,
  program: TsProgram,
  {
    boundary: { forbid, rule },
    roots,
  }: { readonly boundary: ModuleBoundary; readonly roots: readonly string[] },
): Violation[] {
  const paths = forbid.filter((entry) => entry.includes("/"));
  const specifiers = forbid.filter((entry) => !entry.includes("/"));
  const forbidden = (file: string): string | undefined => {
    const at = relative(workspaceRoot, file).split(sep).join("/");
    return paths.find((path) =>
      path.endsWith("/") ? at.includes(path) : at.endsWith(path),
    );
  };
  const inDependency = (file: string) =>
    file.includes(`${sep}node_modules${sep}`);
  // A built-in module such as node:sqlite resolves to an ambient declaration,
  // which the file list does not name, so read the names that each file asks for.
  const named = (name: string) =>
    specifiers.some(
      (specifier) => name === specifier || name.startsWith(`${specifier}/`),
    );
  // A declaration file of a dependency names the whole Node API; only an
  // import from workspace code counts.
  const { queue, parent } = walk(
    program,
    roots,
    (file) => Boolean(forbidden(file)) || inDependency(file),
  );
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
  if (specifiers.length > 0) {
    const asking = queue.filter((file) => !inDependency(file));
    program.loadEdges(asking);
    for (const file of asking)
      for (const name of new Set(program.edges(file).asked))
        if (named(name)) report([...chainTo(file), name]);
  }
  return violations;
}
