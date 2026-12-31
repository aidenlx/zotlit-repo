import { existsSync, globSync, readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";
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
import {
  filesWithIgnored,
  oxlintGlobMatcher,
  listFiles,
} from "./workspace-files.ts";

const CAPABILITY_NAMES: Record<Capability, string> = {
  dom: "the DOM",
  obsidian: "the obsidian module",
  node: "Node",
  electron: "Electron",
  capacitor: "Capacitor",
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
        zotlit?: {
          layer?: FileZone;
          layers?: Record<string, FileZone>;
          entry?: string;
        };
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

const isSource = oxlintGlobMatcher(["src/**/*.{ts,tsx}"]);

function zoneFiles(workspace: Workspace, zone: ZoneName): string[] {
  return workspace.packages
    .flatMap((pkg) =>
      existsSync(join(pkg.dir, "src"))
        ? filesWithIgnored(pkg.dir, "src")
            .filter(isSource)
            .map((file) => join(pkg.dir, file))
        : [],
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

export interface RuntimePlan {
  readonly zones?: readonly ZoneName[];
  readonly builtRoots?: readonly {
    readonly zone: ZoneName;
    readonly files: readonly string[];
  }[];
  readonly boundaries?: readonly ModuleBoundary[];
  readonly contentMappers?: readonly string[];
}

export interface RuntimeResult {
  readonly zones: readonly ZoneReport[];
  readonly builtRoots: readonly ZoneReport[];
  readonly boundaries: readonly BoundaryReport[];
}

export function checkZone(
  workspaceRoot: string,
  zone: ZoneName,
  session?: TsSession,
): ZoneReport {
  return runtimeCheckSync(workspaceRoot, { zones: [zone] }, session).zones[0]!;
}

export function checkRoot(
  workspaceRoot: string,
  zone: ZoneName,
  files: readonly string[],
): ZoneReport {
  return runtimeCheckSync(workspaceRoot, { builtRoots: [{ zone, files }] })
    .builtRoots[0]!;
}

export function checkBoundary(
  workspaceRoot: string,
  boundary: ModuleBoundary,
  session?: TsSession,
): BoundaryReport {
  return runtimeCheckSync(workspaceRoot, { boundaries: [boundary] }, session)
    .boundaries[0]!;
}

export const LARGEST_ZONE_PEAK = 2 * 1024 ** 3;

/** The memory that the workers may take together: half of the memory of the machine or of its cgroup. */
export function memoryBudget(
  total = totalmem(),
  constrained = process.constrainedMemory(),
): number {
  return (constrained > 0 ? Math.min(total, constrained) : total) / 2;
}

/** As many workers as programs, at most half of the cores and as many as the memory budget holds, and at least one. */
export function workerCount({
  cores,
  programs,
  memory,
}: {
  readonly cores: number;
  readonly programs: number;
  readonly memory: number;
}): number {
  return Math.max(
    1,
    Math.min(
      Math.floor(cores / 2),
      programs,
      Math.floor(memory / LARGEST_ZONE_PEAK),
    ),
  );
}

/**
 * Checks each zone and each group of built roots in a worker of its own, so
 * that the programs build at the same time.
 */
export async function runtimeCheck(
  workspaceRoot: string,
  plan: RuntimePlan,
  workers?: number,
): Promise<RuntimeResult> {
  const tasks: RuntimePlan[] = [
    ...(plan.zones ?? []).map((zone) => ({ zones: [zone] })),
    ...(plan.builtRoots ?? []).map((group) => ({ builtRoots: [group] })),
    ...((plan.boundaries?.length ?? 0) > 0
      ? [{ boundaries: plan.boundaries }]
      : []),
  ];
  const results = await mapLimited(
    tasks,
    workers ??
      workerCount({
        cores: availableParallelism(),
        programs: tasks.length,
        memory: memoryBudget(),
      }),
    (task) =>
      inWorker(workspaceRoot, { ...task, contentMappers: plan.contentMappers }),
  );
  return {
    zones: results.flatMap(({ zones }) => zones),
    builtRoots: results.flatMap(({ builtRoots }) => builtRoots),
    boundaries: results.flatMap(({ boundaries }) => boundaries),
  };
}

function inWorker(
  workspaceRoot: string,
  plan: RuntimePlan,
): Promise<RuntimeResult> {
  const worker = new Worker(
    new URL(
      `./runtime-check-worker${extname(import.meta.url)}`,
      import.meta.url,
    ),
    { workerData: { workspaceRoot, plan } },
  );
  return new Promise((done, fail) => {
    worker.once("message", (result: RuntimeResult) => done(result));
    worker.once("error", fail);
    worker.once("exit", (code) => {
      if (code !== 0)
        fail(new Error(`The runtime check worker exited with ${code}.`));
    });
  });
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]!);
      }
    }),
  );
  return results;
}

export function runtimeCheckSync(
  workspaceRoot: string,
  plan: RuntimePlan,
  session?: TsSession,
): RuntimeResult {
  const workspace: Workspace =
    (plan.zones?.length ?? 0) + (plan.builtRoots?.length ?? 0) > 0
      ? readWorkspace(workspaceRoot)
      : { packages: [] };
  const files =
    (plan.boundaries?.length ?? 0) > 0 ? listFiles(workspaceRoot) : [];
  const zones = (plan.zones ?? []).map((zone) => ({
    zone,
    closure: {
      workspace,
      roots: zoneFiles(workspace, zone),
      followsTestSupport: false,
    },
  }));
  const builtRoots = (plan.builtRoots ?? []).map(({ zone, files }) => ({
    zone,
    closure: {
      workspace,
      roots: files.map((file) => resolve(workspaceRoot, file)),
      followsTestSupport: true,
    },
  }));
  const boundaries = (plan.boundaries ?? []).map((boundary) => ({
    boundary,
    roots: boundaryRoots(workspaceRoot, files, boundary),
  }));
  return withSession(
    workspaceRoot,
    { session, contentMappers: plan.contentMappers },
    (open) => {
      // Each closure gets a program of its own: an ambient module that another
      // closure loads, such as `declare module "electron"`, would hide the
      // diagnostic that reports an unresolved import or augmentation.
      const closureReport = ({
        zone,
        closure,
      }: {
        zone: ZoneName;
        closure: Closure;
      }): ZoneReport => {
        if (closure.roots.length === 0)
          return { zone, files: 0, violations: [] };
        using program = zoneProgram(open, zone, closure.roots);
        return {
          zone,
          files: closure.roots.length,
          violations: closureViolations(workspaceRoot, program, {
            ...closure,
            zone,
          }),
        };
      };
      return {
        boundaries: boundaryReports(workspaceRoot, open, boundaries),
        zones: zones.map(closureReport),
        builtRoots: builtRoots.map(closureReport),
      };
    },
  );
}

/** A boundary reads only resolved imports, which do not depend on the other files of a program, so boundaries of one lib set share a program. */
function boundaryReports(
  workspaceRoot: string,
  session: TsSession,
  boundaries: readonly {
    readonly boundary: ModuleBoundary;
    readonly roots: readonly string[];
  }[],
): BoundaryReport[] {
  const libOf = (zone: ZoneName) => JSON.stringify(ZONES[zone].lib);
  const programs = new Map<string, TsProgram>();
  try {
    for (const [lib, group] of Map.groupBy(
      boundaries.filter(({ roots }) => roots.length > 0),
      ({ boundary }) => libOf(boundary.zone),
    ))
      programs.set(
        lib,
        zoneProgram(session, group[0]!.boundary.zone, [
          ...new Set(group.flatMap(({ roots }) => roots)),
        ]),
      );
    return boundaries.map(({ boundary, roots }) =>
      roots.length === 0
        ? { files: 0, violations: [] }
        : {
            files: roots.length,
            violations: boundaryViolations(
              workspaceRoot,
              programs.get(libOf(boundary.zone))!,
              { boundary, roots },
            ),
          },
    );
  } finally {
    for (const program of programs.values()) program[Symbol.dispose]();
  }
}

/** The workspace files, from the workspace root with "/" between the parts, that the program of `roots` in a zone loads. */
export function moduleFiles(
  workspaceRoot: string,
  {
    zone,
    roots,
    contentMappers,
  }: {
    readonly zone: ZoneName;
    readonly roots: readonly string[];
    readonly contentMappers?: readonly string[];
  },
): string[] {
  return withSession(workspaceRoot, { contentMappers }, (open) => {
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

function walk(
  program: TsProgram,
  roots: readonly string[],
  stop: (file: string) => boolean,
): { queue: string[]; firstImporter: Map<string, string | undefined> } {
  const firstImporter = new Map<string, string | undefined>();
  const queue = roots.filter((file) => program.files.has(file));
  for (const file of queue) firstImporter.set(file, undefined);
  let loaded = 0;
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]!;
    if (stop(file)) continue;
    if (i >= loaded) {
      program.loadEdges(queue.slice(i).filter((next) => !stop(next)));
      loaded = queue.length;
    }
    for (const next of program.edges(file).resolvedFiles.toSorted()) {
      if (firstImporter.has(next)) continue;
      firstImporter.set(next, file);
      queue.push(next);
    }
  }
  return { queue, firstImporter };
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

  const { queue, firstImporter } = walk(program, roots, (file) =>
    Boolean(targetOf(file)),
  );
  const importers = new Map<string, string[]>();
  for (const file of queue) {
    if (targetOf(file)) continue;
    for (const next of program.edges(file).resolvedFiles) {
      const list = importers.get(next) ?? [];
      list.push(file);
      importers.set(next, list);
    }
  }
  const chainTo = (file: string): string[] => {
    const chain: string[] = [];
    for (let at: string | undefined = file; at; at = firstImporter.get(at))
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
    if (firstImporter.get(file) === undefined || from.length === 0)
      report(chainTo(file), target.rule);
    else
      for (const importer of from)
        report([...chainTo(importer), target.label], target.rule);
  }

  const { title, typeCheck } = ZONES[zone];
  const checked = queue.filter((file) => !targetOf(file));
  for (const { file, line, code, message } of program.errors(checked)) {
    if (!firstImporter.has(file) || targetOf(file)) continue;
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
  /** Globs from the workspace root, matched as oxlint matches `overrides[].files`; test support in them is left out. */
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
  files: readonly string[],
  { scope }: ModuleBoundary,
): string[] {
  return files
    .filter(oxlintGlobMatcher(scope))
    .filter((file) => !TEST_SUPPORT.test(file))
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
  const isForbiddenSpecifier = (name: string) =>
    specifiers.some(
      (specifier) => name === specifier || name.startsWith(`${specifier}/`),
    );
  const { queue, firstImporter } = walk(
    program,
    roots,
    (file) => Boolean(forbidden(file)) || inDependency(file),
  );
  const chainTo = (file: string): string[] => {
    const chain: string[] = [];
    for (let at: string | undefined = file; at; at = firstImporter.get(at))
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
      for (const name of new Set(program.edges(file).specifiers))
        if (isForbiddenSpecifier(name)) report([...chainTo(file), name]);
  }
  return violations;
}
