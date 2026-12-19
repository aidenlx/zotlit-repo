import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

import { realClockBaseline } from "@zotlit/config/oxlint-test-rules";
import { regex } from "@zotlit/config/regex";

import { getWorkspaceRoot } from "./package-roots.ts";

import scriptsManifest from "#package-manifest" with { type: "json" };

const root = await getWorkspaceRoot(import.meta.dirname);

interface Plan {
  globalCacheInputs: { hashOfInternalDependencies: string };
  tasks: { taskId: string; command: string; inputs: Record<string, string> }[];
}

function plan(tasks: readonly string[]): Plan {
  return JSON.parse(
    execFileSync(
      "pnpm",
      ["exec", "turbo", "run", ...tasks, "--dry=json", "--cache=local:"],
      { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  ) as Plan;
}

function scheduled(tasks: readonly string[]): Set<string> {
  return new Set(
    plan(tasks)
      .tasks.filter(({ command }) => command !== "<NONEXISTENT>")
      .map(({ taskId }) => taskId),
  );
}

const GENERATOR = /^(?:generate(?::.+)?|cf-typegen)$/;

const SCRIPT_ONLY: Record<string, string> = {
  "@zotlit/item-query#generate:unicode":
    "Refreshes the checked-in Unicode tables when Node or regexpp changes.",
  "@zotlit/zotero-types#generate:fixture":
    "a package script with no turbo task: it downloads Zotero client sources",
};

function ignoredPaths(paths: readonly string[]): Set<string> {
  const { stdout } = spawnSync("git", ["check-ignore", "--stdin"], {
    cwd: root,
    encoding: "utf8",
    input: paths.join("\n"),
  });
  return new Set(stdout.split("\n").filter(Boolean));
}

interface Generator {
  readonly task: string;
  readonly directory: string;
  readonly outputs: readonly string[];
  readonly command: string;
}

let listedGenerators: Generator[] | undefined;

function generators(): Generator[] {
  listedGenerators ??= listGenerators();
  return listedGenerators;
}

function listGenerators(): Generator[] {
  const { packages } = JSON.parse(
    execFileSync("pnpm", ["exec", "turbo", "ls", "--output=json"], {
      cwd: root,
      encoding: "utf8",
    }),
  ) as { packages: { items: { name: string }[] } };
  const listed = JSON.parse(
    execFileSync(
      "pnpm",
      [
        "exec",
        "turbo",
        "ls",
        ...packages.items.map(({ name }) => name),
        "--output=json",
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    ),
  ) as {
    packages: {
      name: string;
      tasks: { items: { name: string; command: string }[] };
    }[];
  };
  const candidates = listed.packages.flatMap(({ name, tasks }) =>
    tasks.items
      .filter((task) => GENERATOR.test(task.name) && task.command !== "")
      .map((task) => `${name}#${task.name}`),
  );
  return candidates
    .filter((candidate) => !(candidate in SCRIPT_ONLY))
    .flatMap((candidate) =>
      (
        plan([candidate]).tasks as (Plan["tasks"][number] & {
          directory: string;
          outputs: string[] | null;
        })[]
      ).filter(({ taskId }) => taskId === candidate),
    )
    .flatMap(({ taskId, directory, outputs, command }) =>
      outputs && outputs.length > 0
        ? [{ task: taskId, directory, outputs, command }]
        : [],
    );
}

function ignoredGenerators(): string[] {
  const probes = generators().map(({ task, directory, outputs }) => ({
    task,
    paths: outputs.map((output) =>
      posix.join(directory, output.replaceAll(/\*+/g, "probe")),
    ),
  }));
  const ignored = ignoredPaths(probes.flatMap(({ paths }) => paths));
  return probes
    .filter(({ paths }) => paths.every((path) => ignored.has(path)))
    .map(({ task }) => task)
    .sort();
}

function reviewedGenerators(): string[] {
  const packages = new Set(
    plan(["@zotlit/obsidian#transit", "@zotlit/reader#transit"]).tasks.map(
      ({ taskId }) => taskId.slice(0, taskId.lastIndexOf("#")),
    ),
  );
  return ignoredGenerators().filter((task) =>
    packages.has(task.slice(0, task.lastIndexOf("#"))),
  );
}

describe("turbo.json root task dependencies", { timeout: 30_000 }, () => {
  it.each([
    ["//#lint:repo:deps", ignoredGenerators],
    ["//#review:plugin:deps", reviewedGenerators],
  ] as const)(
    "%s runs every generator that writes git-ignored files its programs read",
    (task, generators) => {
      const runs = scheduled([task]);
      const missing = generators().filter((each) => !runs.has(each));
      expect(missing, `add these to the dependsOn of ${task}`).toEqual([]);
    },
  );

  it("the global hash holds no workspace package source", () => {
    expect(
      plan(["test"]).globalCacheInputs.hashOfInternalDependencies,
      "remove the workspace dependencies of the root package.json",
    ).toBe("");
  });

  it("the @zotlit/scripts tests hash the Companion files its publish tests run", () => {
    const task = plan(["@zotlit/scripts#test"]).tasks.find(
      ({ taskId }) => taskId === "@zotlit/scripts#test",
    );
    const companion = [
      "build-update-json.ts",
      "release-constants.ts",
      "release-host-notes.eta",
    ].map((file) => `../../apps/zotero/scripts/${file}`);
    expect(
      companion.filter((path) => !(path in task!.inputs)),
      "add these to the test inputs in packages/scripts/turbo.json",
    ).toEqual([]);
  });
});

interface Manifest {
  readonly imports?: Record<string, string | { default?: string }>;
  readonly exports?: Record<string, string | { default?: string }>;
}

const MANIFESTS = new Map(
  globSync("{apps,packages}/*/package.json", { cwd: root }).map((path) => {
    const manifest = JSON.parse(
      readFileSync(join(root, path), "utf8"),
    ) as Manifest & { name: string };
    return [manifest.name, { dir: posix.dirname(path), manifest }] as const;
  }),
);

function target(map: Manifest["imports"], key: string): string | undefined {
  for (const [pattern, value] of Object.entries(map ?? {})) {
    const path = typeof value === "string" ? value : value.default;
    if (!path?.startsWith("./")) continue;
    if (pattern === key) return path;
    const [head, tail = ""] = pattern.split("*");
    if (
      pattern.includes("*") &&
      key.startsWith(head!) &&
      key.endsWith(tail) &&
      key.length >= head!.length + tail.length
    )
      return path.replace(
        "*",
        key.slice(head!.length, key.length - tail.length),
      );
  }
  return undefined;
}

function ownerOf(file: string) {
  return [...MANIFESTS.values()].find(({ dir }) => file.startsWith(`${dir}/`));
}

const WORKSPACE_SPECIFIER = regex("^(?<name>@zotlit/[^/]+)(?<subpath>/.+)?$");

function resolveImport(from: string, specifier: string): string | undefined {
  if (specifier.startsWith(".")) {
    return posix.join(posix.dirname(from), specifier);
  }
  const { name, subpath } = WORKSPACE_SPECIFIER.exec(specifier)?.groups ?? {};
  const owner = specifier.startsWith("#")
    ? ownerOf(from)
    : name
      ? MANIFESTS.get(name)
      : undefined;
  const path = specifier.startsWith("#")
    ? target(owner?.manifest.imports, specifier)
    : target(owner?.manifest.exports, subpath ? `.${subpath}` : ".");
  return owner && path ? posix.join(owner.dir, path) : undefined;
}

function importClosure(entries: readonly string[]): Set<string> {
  const reached = new Set(entries);
  const pending = [...entries];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (!/\.[cm]?[jt]sx?$/.test(file) || !existsSync(join(root, file)))
      continue;
    const { program } = parseSync(file, readFileSync(join(root, file), "utf8"));
    for (const node of program.body) {
      const loads =
        (node.type === "ImportDeclaration" && node.importKind !== "type") ||
        ((node.type === "ExportAllDeclaration" ||
          node.type === "ExportNamedDeclaration") &&
          node.exportKind !== "type");
      if (!loads || !node.source) continue;
      const next = resolveImport(file, node.source.value);
      if (next && !reached.has(next)) {
        reached.add(next);
        pending.push(next);
      }
    }
  }
  return reached;
}

describe("the order of the generators", { timeout: 120_000 }, () => {
  it("runs each generator after every generator that writes a file its scripts import", () => {
    const all = generators();
    const unordered = all.flatMap(({ task, directory, command }) => {
      const scripts = command
        .split(/\s+/)
        .filter((word) => /\.[cm]?[jt]s$/.test(word))
        .map((word) => posix.join(directory, word));
      const imported = [...importClosure(scripts)];
      const writers = all.filter(
        (other) =>
          other.task !== task &&
          imported.some((file) =>
            other.outputs.some((output) =>
              posix.matchesGlob(file, posix.join(other.directory, output)),
            ),
          ),
      );
      if (writers.length === 0) return [];
      const runs = scheduled([task]);
      return writers
        .filter((writer) => !runs.has(writer.task))
        .map(
          (writer) =>
            `${task} imports a file that ${writer.task} writes: add "${writer.task}" to the dependsOn of "${task.slice(task.lastIndexOf("#") + 1)}" in ${directory}/turbo.json`,
        );
    });
    expect(unordered).toEqual([]);
  });
});

const SCRIPTS = "packages/scripts";
const TRANSIT = "@zotlit/scripts#transit";
const CLOCK_BASELINE = "packages/config/oxlint-test-rules.ts";

function git(
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
  input?: string,
): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...env },
    input,
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function transitInputs(): Set<string> {
  const task = plan([TRANSIT]).tasks.find(({ taskId }) => taskId === TRANSIT);
  return new Set(Object.keys(task!.inputs));
}

const PATH_REFERENCE = regex(
  "packages/scripts/((?:lib|scripts)/[\\w./-]*\\w)",
  "g",
);
const IMPORT = regex(
  "(?:from\\s*|import\\s*\\(\\s*|import\\s+)[\"']([^\"']+)[\"']",
  "g",
);

function trackedUnder(path: string): string[] {
  return git(["ls-files", "--", path]).split("\n").filter(Boolean);
}

function consumerSurface(): Set<string> {
  const manifest: {
    imports: Record<string, string>;
    exports: Record<string, string>;
  } = scriptsManifest;
  const alias = (specifier: string): string | undefined => {
    for (const [key, target] of Object.entries(manifest.imports)) {
      if (key === specifier) return target;
      if (key.endsWith("*") && specifier.startsWith(key.slice(0, -1))) {
        return target.replace("*", specifier.slice(key.length - 1));
      }
    }
    return undefined;
  };
  const surface = new Set<string>();
  const pending: string[] = [];
  const add = (path: string): void => {
    const file = posix.normalize(path);
    for (const each of trackedUnder(posix.join(SCRIPTS, file))) {
      const inner = posix.relative(SCRIPTS, each);
      if (!surface.has(inner)) {
        surface.add(inner);
        pending.push(inner);
      }
    }
  };
  const outside = git([
    "grep",
    "-o",
    "-E",
    "packages/scripts/(lib|scripts)/[A-Za-z0-9_./-]+",
    "--",
    "apps",
    "packages",
    "skills",
    `:!${SCRIPTS}`,
    ":!*.md",
    ":!*.mdx",
  ]);
  for (const line of outside.split("\n")) {
    const at = line.indexOf(":");
    for (const [reference, path] of line.slice(at + 1).matchAll(PATH_REFERENCE))
      if (
        line.slice(0, at) !== CLOCK_BASELINE ||
        !Object.hasOwn(realClockBaseline, reference)
      )
        add(path!);
  }
  for (const target of Object.values(manifest.exports)) add(target);
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (!/\.(?:ts|mjs|js)$/.test(file)) continue;
    const text = readFileSync(join(root, SCRIPTS, file), "utf8");
    for (const [, path] of text.matchAll(PATH_REFERENCE)) add(path!);
    for (const [, specifier] of text.matchAll(IMPORT)) {
      const target = specifier!.startsWith(".")
        ? posix.join(posix.dirname(file), specifier!)
        : specifier!.startsWith("#")
          ? alias(specifier!)
          : specifier!.startsWith("@zotlit/scripts/")
            ? manifest.exports[
                `./${specifier!.slice("@zotlit/scripts/".length)}`
              ]
            : undefined;
      if (target && existsSync(join(root, SCRIPTS, target))) add(target);
    }
  }
  return surface;
}

function commitWith(path?: string): string {
  const index = mkdtempSync(join(tmpdir(), "turbo-affected-"));
  const env = {
    GIT_INDEX_FILE: join(index, "index"),
    GIT_AUTHOR_NAME: "probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
  };
  try {
    git(["read-tree", "HEAD"], env);
    if (path) {
      const blob = git(
        ["hash-object", "-w", "--stdin"],
        env,
        `${git(["show", `HEAD:${path}`])}\n// probe\n`,
      );
      git(["update-index", "--cacheinfo", `100644,${blob},${path}`], env);
    }
    const tree = git(["write-tree"], env);
    return git(["commit-tree", tree, "-p", "HEAD", "-m", "probe"], env);
  } finally {
    rmSync(index, { recursive: true, force: true });
  }
}

function affectedTests(head: string): Set<string> {
  const run = JSON.parse(
    execFileSync(
      "pnpm",
      [
        "exec",
        "turbo",
        "run",
        "test",
        "--affected",
        "--dry=json",
        "--cache=local:",
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, TURBO_SCM_BASE: "HEAD", TURBO_SCM_HEAD: head },
        maxBuffer: 256 * 1024 * 1024,
      },
    ),
  ) as Plan;
  return new Set(
    run.tasks
      .filter(
        ({ taskId, command }) =>
          command !== "<NONEXISTENT>" && taskId.endsWith("#test"),
      )
      .map(({ taskId }) => taskId),
  );
}

describe("the @zotlit/scripts transit inputs", { timeout: 30_000 }, () => {
  it("hold every file that another workspace imports or runs", () => {
    const inputs = transitInputs();
    expect(
      [...consumerSurface()].filter((file) => !inputs.has(file)).sort(),
      "remove these from the transit exclusions in packages/scripts/turbo.json",
    ).toEqual([]);
  });

  it("leave out the scripts that no other workspace runs", () => {
    const surface = consumerSurface();
    expect(
      [...transitInputs()]
        .filter((file) => file.startsWith("scripts/") && !surface.has(file))
        .sort(),
      "list only the scripts other workspaces run in the transit inputs of packages/scripts/turbo.json",
    ).toEqual([]);
  });

  it("a change to an unimported script leaves the tests of other packages out of --affected", () => {
    const dirty = affectedTests(commitWith());
    const changed = affectedTests(
      commitWith(`${SCRIPTS}/scripts/check-agent-guides.ts`),
    );
    expect(
      [...changed]
        .filter((task) => !dirty.has(task) && task !== "@zotlit/scripts#test")
        .sort(),
    ).toEqual([]);
    expect(changed).toContain("@zotlit/scripts#test");
  });

  it("a change to the Electron test launcher keeps the tests that import it in --affected, and leaves out the other dependents of @zotlit/scripts", () => {
    const dirty = affectedTests(commitWith());
    const changed = affectedTests(
      commitWith("packages/electron-renderer/src/index.ts"),
    );
    expect([...changed]).toEqual(
      expect.arrayContaining([
        "@zotlit/annotations#test",
        "@zotlit/pdf-reader#test",
        "@zotlit/resources#test",
      ]),
    );
    const added = [...changed].filter((task) => !dirty.has(task));
    expect(added).not.toEqual(expect.arrayContaining(["@zotlit/scripts#test"]));
    expect(added).not.toEqual(expect.arrayContaining(["@zotlit/zotero#test"]));
  });
});
