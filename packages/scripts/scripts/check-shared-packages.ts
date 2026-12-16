#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";

import { getWorkspaceRoot } from "#package-roots";

interface CommandOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
}

interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly license?: string;
  readonly private?: boolean;
  readonly files?: readonly string[];
  readonly exports?: Readonly<Record<string, unknown>>;
  readonly imports?: Readonly<Record<string, unknown>>;
  readonly bin?: Readonly<Record<string, string>>;
  readonly publishConfig?: {
    readonly exports?: Readonly<Record<string, unknown>>;
    readonly imports?: Readonly<Record<string, unknown>>;
    readonly bin?: Readonly<Record<string, string>>;
  };
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

const PACKAGES = ["config", "scripts"] as const;
const DIST_GLOB = "dist/**/*.js";
const VERSION = "0.1.0";
const stepName = { value: "start" };

function run(
  command: string,
  args: readonly string[],
  options: CommandOptions = {},
): CommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

interface RunCommand extends CommandOptions {
  readonly args?: readonly string[];
}

function mustRun(
  step: string,
  command: string,
  options: RunCommand = {},
): CommandResult {
  const args = options.args ?? [];
  const result = run(command, args, options);
  if (result.status !== 0) {
    throw new Error(
      `${step} failed: ${command} ${args.join(" ")}\n${result.stderr}${result.stdout}`,
    );
  }
  return result;
}

function normalize(path: string): string {
  return path.replace(/^\.\//u, "");
}

function distPathOf(source: string): string {
  return `dist/${source.replace(/\.ts$/u, ".js")}`;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

interface EntryContext {
  readonly pkg: string;
  readonly section: string;
  readonly shipped: ReadonlySet<string>;
  readonly buildFiles: ReadonlySet<string>;
}

function validateEntries(
  entries: Readonly<Record<string, unknown>>,
  { pkg, section, shipped, buildFiles }: EntryContext,
): void {
  for (const [key, target] of Object.entries(entries)) {
    if (typeof target === "string") {
      check(
        target === "./package.json" || target.endsWith(".json"),
        `${pkg}: ${section}["${key}"] is a string target that is not JSON`,
      );
      if (target !== "./package.json") {
        check(
          shipped.has(normalize(target)),
          `${pkg}: ${section}["${key}"] names ${target}, which is not a shipped file`,
        );
      }
      continue;
    }
    check(
      typeof target === "object" && target !== null,
      `${pkg}: ${section}["${key}"] must have a types and default target`,
    );
    const record = target as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(record).toSorted(),
      ["default", "types"],
      `${pkg}: ${section}["${key}"] has wrong conditions`,
    );
    const types = record.types;
    const defaults = record.default;
    check(
      typeof types === "string",
      `${pkg}: ${section}["${key}"] has no types`,
    );
    check(
      typeof defaults === "string",
      `${pkg}: ${section}["${key}"] has no default`,
    );
    const source = normalize(types);
    check(
      shipped.has(source),
      `${pkg}: ${section}["${key}"] types ${types} is not a shipped file`,
    );
    check(
      source.endsWith(".ts"),
      `${pkg}: ${section}["${key}"] types ${types} is not a TypeScript file`,
    );
    check(
      buildFiles.has(source),
      `${pkg}: ${section}["${key}"] types ${types} is not in tsconfig.build.json`,
    );
    check(
      defaults === `./${distPathOf(source)}`,
      `${pkg}: ${section}["${key}"] default ${defaults} is not ./${distPathOf(source)}`,
    );
  }
}

function validatePackage(
  folder: string,
  manifest: Manifest,
  pkgDir: string,
): { shipped: Set<string>; buildFiles: string[] } {
  check(manifest.version === VERSION, `${folder}: version must be ${VERSION}`);
  check(manifest.license === "MIT", `${folder}: license must be MIT`);
  check(manifest.private === undefined, `${folder}: remove private`);
  check(isFile(join(pkgDir, "LICENSE")), `${folder}: LICENSE file is missing`);
  check(
    readFileSync(join(pkgDir, "LICENSE"), "utf8").startsWith("MIT License"),
    `${folder}: LICENSE is not MIT`,
  );
  const files = manifest.files;
  check(files !== undefined, `${folder}: package.json has no files list`);
  check(
    new Set(files).size === files.length,
    `${folder}: files has a duplicate entry`,
  );
  check(files.includes("LICENSE"), `${folder}: files lacks LICENSE`);
  check(files.includes(DIST_GLOB), `${folder}: files lacks ${DIST_GLOB}`);
  const shipped = new Set(files.filter((entry) => entry !== DIST_GLOB));
  for (const file of shipped) {
    check(!file.includes("*"), `${folder}: files holds glob ${file}`);
    check(
      !file.includes(".."),
      `${folder}: files escapes the package: ${file}`,
    );
    check(
      isFile(join(pkgDir, file)),
      `${folder}: shipped file ${file} is missing`,
    );
    if (file === "LICENSE") continue;
    check(
      file.endsWith(".ts") || file.endsWith(".json"),
      `${folder}: shipped file ${file} is not source or config`,
    );
    check(
      !/(?:__fixtures__|\.test\.|\.spec\.)/u.test(file),
      `${folder}: files holds a test or fixture: ${file}`,
    );
  }
  const buildConfig = readJson<{ files?: readonly string[] }>(
    join(pkgDir, "tsconfig.build.json"),
  );
  check(
    buildConfig.files !== undefined,
    `${folder}: tsconfig.build.json has no files`,
  );
  const buildFiles = buildConfig.files.map(normalize);
  check(
    new Set(buildFiles).size === buildFiles.length,
    `${folder}: tsconfig.build.json has a duplicate file`,
  );
  const buildSet = new Set(buildFiles);
  for (const file of buildFiles) {
    check(file.endsWith(".ts"), `${folder}: ${file} is not TypeScript`);
    check(!file.includes(".."), `${folder}: ${file} escapes the package`);
    check(
      isFile(join(pkgDir, file)),
      `${folder}: build file ${file} is missing`,
    );
    check(shipped.has(file), `${folder}: build file ${file} is not in files`);
  }
  const publish = manifest.publishConfig ?? {};
  const publishExports = publish.exports ?? {};
  const publishImports = publish.imports ?? {};
  const publishBin = publish.bin ?? {};
  const jsonSources = new Set<string>();
  for (const target of Object.values(publishExports)) {
    if (
      typeof target === "string" &&
      target.endsWith(".json") &&
      target !== "./package.json"
    )
      jsonSources.add(normalize(target));
  }
  const expectedShipped = new Set([...buildFiles, ...jsonSources, "LICENSE"]);
  const missingFromFiles = [...expectedShipped].filter(
    (file) => !shipped.has(file),
  );
  const extraInFiles = [...shipped].filter(
    (file) => !expectedShipped.has(file),
  );
  check(
    missingFromFiles.length === 0,
    `${folder}: files lacks ${missingFromFiles.join(", ")}`,
  );
  check(
    extraInFiles.length === 0,
    `${folder}: files has unlisted shipped files: ${extraInFiles.join(", ")}`,
  );
  const entryContext = {
    pkg: `${folder} publishConfig`,
    shipped,
    buildFiles: buildSet,
  };
  validateEntries(publishExports, { ...entryContext, section: "exports" });
  validateEntries(publishImports, { ...entryContext, section: "imports" });
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    if (typeof target !== "string") continue;
    const source = normalize(target);
    if (!source.endsWith(".ts") || !shipped.has(source)) continue;
    check(
      publishExports[key] !== undefined,
      `${folder}: publishConfig.exports lacks shipped export ${key}`,
    );
    const entry = publishExports[key];
    check(
      typeof entry === "object" && entry !== null,
      `${folder}: publishConfig.exports["${key}"] is not a types/default entry`,
    );
    const record = entry as Record<string, unknown>;
    const types = record.types;
    check(
      typeof types === "string" && normalize(types) === source,
      `${folder}: publishConfig.exports["${key}"] does not map types to ${target}`,
    );
    check(
      record.default === `./${distPathOf(source)}`,
      `${folder}: publishConfig.exports["${key}"] does not map default to ./${distPathOf(source)}`,
    );
  }
  const usedInternal = new Set<string>();
  for (const file of buildFiles) {
    const text = readFileSync(join(pkgDir, file), "utf8");
    for (const match of text.matchAll(
      /(?:from\s+|import\s*\(\s*|import\s+)["']#[^"']+["']/gu,
    ))
      usedInternal.add(match[0].split(/["']/u)[1]!);
  }
  for (const key of usedInternal)
    check(
      publishImports[key] !== undefined,
      `${folder}: shipped code imports ${key}, which publishConfig.imports lacks`,
    );
  for (const [name, target] of Object.entries(publishBin)) {
    check(
      target.startsWith("./dist/") && target.endsWith(".js"),
      `${folder}: bin ${name} does not point at dist JavaScript: ${target}`,
    );
    const source = `${target.slice("./dist/".length).replace(/\.js$/u, ".ts")}`;
    check(
      buildSet.has(source),
      `${folder}: bin ${name} target ${target} has no ${source} in tsconfig.build.json`,
    );
  }
  return { shipped, buildFiles };
}

function packPackage(root: string, folder: string, scratch: string): string {
  const pkgDir = join(root, folder);
  const packDir = join(scratch, `pack-${folder.replace("/", "-")}`);
  mkdirSync(packDir, { recursive: true });
  rmSync(join(pkgDir, "dist"), { recursive: true, force: true });
  mustRun(`${folder}: pack`, "pnpm", {
    args: ["pack", "--pack-destination", packDir],
    cwd: pkgDir,
  });
  rmSync(join(pkgDir, "dist"), { recursive: true, force: true });
  const tarballs = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
  check(
    tarballs.length === 1,
    `${folder}: pnpm pack wrote ${tarballs.join(", ")}`,
  );
  return join(packDir, tarballs[0]!);
}

interface InspectInput {
  readonly folder: string;
  readonly tarball: string;
  readonly manifest: Manifest;
  readonly shipped: ReadonlySet<string>;
  readonly buildFiles: readonly string[];
  readonly scratch: string;
}

function inspectTarball({
  folder,
  tarball,
  manifest,
  shipped,
  buildFiles,
  scratch,
}: InspectInput): void {
  const listing = mustRun(`${folder}: list tarball`, "tar", {
    args: ["-tzf", tarball],
  }).stdout;
  const packedFiles = new Set(
    listing
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) => line !== "" && line !== "package/" && line !== "package",
      )
      .map((line) => line.replace(/^package\//u, "")),
  );
  const expected = new Set([
    "package.json",
    ...shipped,
    ...buildFiles.map(distPathOf),
  ]);
  const missing = [...expected].filter((file) => !packedFiles.has(file));
  const extra = [...packedFiles].filter((file) => !expected.has(file));
  check(
    missing.length === 0,
    `${folder}: packed form lacks ${missing.join(", ")}`,
  );
  check(
    extra.length === 0,
    `${folder}: packed form holds unexpected files: ${extra.join(", ")}`,
  );
  const unpacked = join(scratch, `unpacked-${folder.replace("/", "-")}`);
  rmSync(unpacked, { recursive: true, force: true });
  mkdirSync(unpacked, { recursive: true });
  mustRun(`${folder}: extract tarball`, "tar", {
    args: ["-xzf", tarball, "-C", unpacked],
  });
  const pkgDir = join(unpacked, "package");
  const packedManifest = readJson<Manifest>(join(pkgDir, "package.json"));
  check(
    packedManifest.name === manifest.name,
    `${folder}: packed name differs`,
  );
  check(
    packedManifest.version === VERSION,
    `${folder}: packed version differs`,
  );
  check(packedManifest.license === "MIT", `${folder}: packed license differs`);
  check(
    packedManifest.private === undefined,
    `${folder}: packed manifest has private`,
  );
  assert.deepEqual(
    packedManifest.exports,
    manifest.publishConfig?.exports,
    `${folder}: packed exports differ from publishConfig.exports`,
  );
  if (manifest.publishConfig?.imports !== undefined)
    assert.deepEqual(
      packedManifest.imports,
      manifest.publishConfig.imports,
      `${folder}: packed imports differ from publishConfig.imports`,
    );
  if (manifest.publishConfig?.bin !== undefined)
    assert.deepEqual(
      packedManifest.bin,
      manifest.publishConfig.bin,
      `${folder}: packed bin differs from publishConfig.bin`,
    );
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ] as const)
    for (const [name, version] of Object.entries(packedManifest[section] ?? {}))
      check(
        !version.startsWith("workspace:") && !version.startsWith("catalog:"),
        `${folder}: packed ${section}.${name} keeps ${version}`,
      );
  for (const [key, target] of Object.entries(packedManifest.exports ?? {})) {
    if (typeof target === "string") {
      if (target !== "./package.json")
        check(
          packedFiles.has(normalize(target)),
          `${folder}: packed export ${key} names missing ${target}`,
        );
      continue;
    }
    const record = target as Record<string, unknown>;
    for (const [condition, path] of Object.entries(record))
      check(
        typeof path === "string" && packedFiles.has(normalize(path)),
        `${folder}: packed export ${key} ${condition} names missing ${JSON.stringify(path)}`,
      );
  }
  for (const [key, target] of Object.entries(packedManifest.imports ?? {})) {
    if (typeof target === "string") continue;
    const record = target as Record<string, unknown>;
    for (const [condition, path] of Object.entries(record))
      check(
        typeof path === "string" && packedFiles.has(normalize(path)),
        `${folder}: packed import ${key} ${condition} names missing ${JSON.stringify(path)}`,
      );
  }
  for (const [name, target] of Object.entries(packedManifest.bin ?? {}))
    check(
      packedFiles.has(normalize(target)),
      `${folder}: packed bin ${name} names missing ${target}`,
    );
  for (const file of [...packedFiles].filter(
    (entry) => entry.startsWith("dist/") && entry.endsWith(".js"),
  )) {
    const text = readFileSync(join(pkgDir, file), "utf8");
    for (const match of text.matchAll(
      /(?:from\s*|import\s*\(\s*)["']\.\.?\/[^"']+["']/gu,
    )) {
      const specifier = match[0].split(/["']/u)[1]!;
      const target = normalize(
        relative(pkgDir, resolve(dirname(join(pkgDir, file)), specifier))
          .split(sep)
          .join("/"),
      );
      check(
        packedFiles.has(target),
        `${folder}: ${file} imports missing ${specifier}`,
      );
    }
    for (const match of text.matchAll(
      /(?<![/\w-])oxlint-plugin-[a-z0-9-]+\.(?:ts|js)\b/gu,
    )) {
      const name = match[0].replace(/\.(?:ts|js)$/u, ".js");
      check(
        packedFiles.has(`dist/${name}`),
        `${folder}: ${file} names missing plugin ${match[0]}`,
      );
    }
  }
}

function installedVersion(root: string, from: string, name: string): string {
  const require = createRequire(join(root, from, "package.json"));
  return readJson<{ version: string }>(require.resolve(`${name}/package.json`))
    .version;
}

function writeConsumer(
  root: string,
  consumer: string,
  tarballs: Readonly<Record<(typeof PACKAGES)[number], string>>,
): void {
  const versions = {
    "@effect/tsgo": installedVersion(root, "packages/config", "@effect/tsgo"),
    effect: installedVersion(root, "packages/config", "effect"),
    oxfmt: installedVersion(root, "packages/config", "oxfmt"),
    oxlint: installedVersion(root, "packages/config", "oxlint"),
    vitest: installedVersion(root, "packages/scripts", "vitest"),
  };
  const spec = (file: string) =>
    `file:${relative(consumer, file).split(sep).join("/")}`;
  const configSpec = spec(tarballs.config);
  const scriptsSpec = spec(tarballs.scripts);
  const manifest = {
    name: "zotlit-shared-tooling-consumer",
    private: true,
    type: "module",
    dependencies: {
      "@zotlit/config": configSpec,
      "@zotlit/scripts": scriptsSpec,
    },
    devDependencies: versions,
  };
  writeFileSync(
    join(consumer, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  writeFileSync(
    join(consumer, "pnpm-workspace.yaml"),
    `packages: []\noverrides:\n  "@zotlit/config": ${JSON.stringify(configSpec)}\n`,
  );
  writeFileSync(join(consumer, ".gitignore"), "node_modules\n");
  mkdirSync(join(consumer, "packages/scripts"), { recursive: true });
  writeFileSync(
    join(consumer, "packages/scripts/vendor-sources.ts"),
    "export const SOURCES = {};\n",
  );
  writeFileSync(join(consumer, "message.txt"), "feat: test the packed bins\n");
  writeFileSync(
    join(consumer, "attribution.txt"),
    "feat: test\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n",
  );
  mustRun("consumer: git init", "git", {
    args: ["init", "--quiet"],
    cwd: consumer,
  });
  writeFileSync(
    join(consumer, "import-all.mjs"),
    `import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
for (const name of ["@zotlit/config", "@zotlit/scripts"]) {
  const manifestPath = require.resolve(\`\${name}/package.json\`);
  const dir = dirname(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    if (key === "./package.json") continue;
    if (typeof target === "string") {
      if (!target.endsWith(".json")) throw new Error(\`\${name} \${key}: not JSON\`);
      JSON.parse(readFileSync(join(dir, target), "utf8"));
      continue;
    }
    if (typeof target.types !== "string" || typeof target.default !== "string")
      throw new Error(\`\${name} \${key}: bad export\`);
    if (!existsSync(join(dir, target.types)))
      throw new Error(\`\${name} \${key}: missing types \${target.types}\`);
    if (!existsSync(join(dir, target.default)))
      throw new Error(\`\${name} \${key}: missing default \${target.default}\`);
    await import(\`\${name}/\${key.slice(2)}\`);
  }
  for (const [key, target] of Object.entries(manifest.imports ?? {})) {
    if (typeof target.types !== "string" || typeof target.default !== "string")
      throw new Error(\`\${name} \${key}: bad import\`);
    if (!existsSync(join(dir, target.types)))
      throw new Error(\`\${name} \${key}: missing import types \${target.types}\`);
    if (!existsSync(join(dir, target.default)))
      throw new Error(\`\${name} \${key}: missing import default \${target.default}\`);
  }
  console.log(\`\${name}: \${Object.keys(manifest.exports ?? {}).length} exports imported\`);
}
`,
  );
}

function binPath(consumer: string, name: string): string {
  const path = join(consumer, "node_modules/.bin", name);
  return process.platform === "win32" ? `${path}.cmd` : path;
}

function runBins(consumer: string, scratch: string): void {
  const manifest = readJson<Manifest>(
    join(consumer, "node_modules/@zotlit/scripts/package.json"),
  );
  const bins = manifest.bin ?? {};
  assert.deepEqual(
    Object.keys(bins).toSorted(),
    [
      "zotlit-ai-attribution",
      "zotlit-commit-tree",
      "zotlit-design-warnings",
      "zotlit-prepare",
      "zotlit-vendor-upstream",
    ],
    "the check must run each bin of @zotlit/scripts",
  );
  for (const name of Object.keys(bins))
    check(
      existsSync(binPath(consumer, name)),
      `bin ${name} is missing from node_modules/.bin`,
    );
  mustRun(
    "bin zotlit-ai-attribution",
    binPath(consumer, "zotlit-ai-attribution"),
    { args: ["message", join(consumer, "message.txt")], cwd: consumer },
  );
  const rejected = run(
    binPath(consumer, "zotlit-ai-attribution"),
    ["message", join(consumer, "attribution.txt")],
    { cwd: consumer },
  );
  check(
    rejected.status === 1,
    `bin zotlit-ai-attribution did not reject an attribution line: exit ${rejected.status}`,
  );
  const gitDir = join(scratch, "commit-tree");
  mkdirSync(gitDir, { recursive: true });
  mustRun("bin zotlit-commit-tree: git init", "git", {
    args: ["init", "--quiet"],
    cwd: gitDir,
  });
  mustRun("bin zotlit-commit-tree", binPath(consumer, "zotlit-commit-tree"), {
    cwd: gitDir,
  });
  mustRun(
    "bin zotlit-design-warnings",
    binPath(consumer, "zotlit-design-warnings"),
    { cwd: consumer, input: `${JSON.stringify({ findings: [] })}\n` },
  );
  const fakeBin = join(scratch, "fake-bin");
  mkdirSync(fakeBin, { recursive: true });
  const stubLog = join(scratch, "prepare-stub.log");
  for (const [name, line] of [
    ["effect-tsgo", "effect-tsgo $*"],
    ["lefthook", "lefthook $*"],
  ] as const) {
    const file = join(fakeBin, name);
    writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "${line}" >> "$STUB_LOG"\n`);
    chmodSync(file, 0o755);
  }
  mustRun("bin zotlit-prepare", binPath(consumer, "zotlit-prepare"), {
    cwd: consumer,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
      STUB_LOG: stubLog,
    },
  });
  const prepareLog = readFileSync(stubLog, "utf8");
  check(
    prepareLog.includes("effect-tsgo patch --no-typescript --oxlint --tsrs"),
    "bin zotlit-prepare did not run effect-tsgo patch",
  );
  check(
    prepareLog.includes("lefthook install"),
    "bin zotlit-prepare did not run lefthook install",
  );
  const vendor = mustRun(
    "bin zotlit-vendor-upstream",
    binPath(consumer, "zotlit-vendor-upstream"),
    { args: ["--check"], cwd: consumer },
  );
  check(
    vendor.stdout.includes("Each vendored copy agrees"),
    `bin zotlit-vendor-upstream printed: ${vendor.stdout}`,
  );
}

async function main(): Promise<void> {
  const root = await getWorkspaceRoot(import.meta.dirname);
  const scratchParent = join(root, ".scratch", "shared-tooling-pkg");
  mkdirSync(scratchParent, { recursive: true });
  const scratch = mkdtempSync(join(scratchParent, "run-"));
  try {
    const tarballs: Record<string, string> = {};
    for (const name of PACKAGES) {
      stepName.value = `validate ${name} manifest and lists`;
      const folder = `packages/${name}`;
      const pkgDir = join(root, folder);
      const manifest = readJson<Manifest>(join(pkgDir, "package.json"));
      const { shipped, buildFiles } = validatePackage(folder, manifest, pkgDir);
      stepName.value = `pack ${name}`;
      const tarball = packPackage(root, folder, scratch);
      stepName.value = `inspect ${name} tarball`;
      inspectTarball({
        folder,
        tarball,
        manifest,
        shipped,
        buildFiles,
        scratch,
      });
      tarballs[name] = tarball;
    }
    const consumer = mkdtempSync(join(scratch, "consumer-"));
    stepName.value = "install tarballs in a scratch consumer";
    writeConsumer(
      root,
      consumer,
      tarballs as Record<(typeof PACKAGES)[number], string>,
    );
    mustRun("consumer: install tarballs", "pnpm", {
      args: [
        "install",
        "--ignore-scripts",
        "--prefer-offline",
        "--reporter=append-only",
      ],
      cwd: consumer,
    });
    stepName.value = "import every export";
    const imported = mustRun("import every export", "node", {
      args: ["import-all.mjs"],
      cwd: consumer,
    });
    check(
      imported.stdout.includes("@zotlit/config:") &&
        imported.stdout.includes("@zotlit/scripts:"),
      `import-all printed: ${imported.stdout}`,
    );
    stepName.value = "run every bin";
    runBins(consumer, scratch);
    rmSync(scratch, { recursive: true, force: true });
    console.log(
      `shared-packages: @zotlit/config and @zotlit/scripts ${VERSION} pack, install, import every export and run every bin.`,
    );
  } catch (error) {
    console.error(
      `Shared packages check failed at ${stepName.value}. Scratch: ${scratch}`,
    );
    throw error;
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
