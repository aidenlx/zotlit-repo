#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "#package-roots";

const FOLDERS = {
  brand: "assets/logo",
  config: "packages/config",
  scripts: "packages/scripts",
  shared: "packages/shared",
} as const;
type PackageName = keyof typeof FOLDERS;
const PACKAGES = Object.keys(FOLDERS) as PackageName[];
const DIST_GLOB = "dist/**/*.js";
const REPOSITORY_URL = "git+https://github.com/aidenlx/zotlit-repo.git";
const { output } = await yargs(hideBin(process.argv))
  .usage(
    "$0 [--output <folder>]\n\nPack the shared packages, install them in a scratch consumer, import every export and run every bin.",
  )
  .option("output", {
    type: "string",
    requiresArg: true,
    describe: "the folder that gets the checked tarballs",
  })
  .parserConfiguration({ "duplicate-arguments-array": false })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();
let step = "start";

interface Options {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly args?: readonly string[];
}

interface Result {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly license?: string;
  readonly repository?: { readonly url?: string; readonly directory?: string };
  readonly private?: boolean;
  readonly files?: readonly string[];
  readonly exports?: Readonly<Record<string, unknown>>;
  readonly imports?: Readonly<Record<string, unknown>>;
  readonly bin?: Readonly<Record<string, string>>;
  readonly publishConfig?: Pick<Manifest, "exports" | "imports" | "bin">;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

function fail(message: string): never {
  throw new Error(message);
}

function run(
  command: string,
  args: readonly string[],
  options: Options = {},
): Result {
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

function mustRun(name: string, command: string, options: Options = {}): Result {
  const { args = [], ...rest } = options;
  const result = run(command, args, rest);
  if (result.status !== 0)
    fail(
      `${name} failed: ${command} ${args.join(" ")}\n${result.stderr}${result.stdout}`,
    );
  return result;
}

const normalize = (path: string) => path.replace(/^\.\//u, "");
const distPathOf = (source: string) =>
  `dist/${source.replace(/\.tsx?$/u, ".js")}`;
const declarationOf = (source: string) =>
  distPathOf(source).replace(/\.js$/u, ".d.ts");
const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
const readJson = <T>(path: string) =>
  JSON.parse(readFileSync(path, "utf8")) as T;

function entryTargets(target: unknown): string[] {
  if (typeof target === "string") return [target];
  if (typeof target !== "object" || target === null) return [];
  return Object.values(target).filter(
    (value): value is string => typeof value === "string",
  );
}

const SPDX_LICENSE = /(?<=SPDX-License-Identifier:\s*)\S+/u;
const ASSET = /\.(?:css|ico|json|md|png|svg|wasm|woff2)$/u;
const LICENCES = new Set(["LICENSE", "OFL.txt"]);

function validateEntries(
  prefix: string,
  entries: Readonly<Record<string, unknown>>,
  context: {
    readonly shipped: ReadonlySet<string>;
    readonly buildFiles: ReadonlySet<string>;
  },
): void {
  const { shipped, buildFiles } = context;
  for (const [key, target] of Object.entries(entries)) {
    const where = `${prefix}["${key}"]`;
    if (typeof target === "string") {
      if (target !== "./package.json" && !ASSET.test(target))
        fail(`${where} is a string target that is not an asset`);
      if (target !== "./package.json" && !shipped.has(normalize(target)))
        fail(`${where} names ${target}, which is not a shipped file`);
      continue;
    }
    if (typeof target !== "object" || target === null)
      fail(`${where} must have a types and default target`);
    const record = target as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(record).toSorted(),
      ["default", "types"],
      `${where} has wrong conditions`,
    );
    const { types, default: defaults } = record;
    if (typeof types !== "string") fail(`${where} has no types`);
    if (typeof defaults !== "string") fail(`${where} has no default`);
    if (!defaults.startsWith("./dist/") || !defaults.endsWith(".js"))
      fail(`${where} default must name built JavaScript in dist`);
    const source = [...buildFiles].find(
      (file) => `./${distPathOf(file)}` === defaults,
    );
    if (source === undefined)
      fail(`${where} default ${defaults} has no build input`);
    if (
      types !== `./${declarationOf(source)}` ||
      !shipped.has(normalize(types))
    )
      fail(`${where} must ship ./${declarationOf(source)} for ${defaults}`);
  }
}

function validatePackage(
  folder: string,
  manifest: Manifest,
  pkgDir: string,
): { shipped: Set<string>; buildFiles: string[] } {
  function bad(message: string): never {
    return fail(`${folder}: ${message}`);
  }
  if (manifest.license !== "MIT") bad("license must be MIT");
  if (manifest.private !== undefined) bad("remove private");
  if (manifest.repository?.url !== REPOSITORY_URL)
    bad(`repository.url must be ${REPOSITORY_URL}`);
  if (manifest.repository.directory !== folder)
    bad(`repository.directory must be ${folder}`);
  if (!isFile(join(pkgDir, "LICENSE"))) bad("LICENSE file is missing");
  if (
    !readFileSync(join(pkgDir, "LICENSE"), "utf8")
      .trimStart()
      .startsWith("MIT License")
  )
    bad("LICENSE does not match MIT");
  const files = manifest.files;
  if (files === undefined) bad("package.json has no files list");
  if (new Set(files).size !== files.length) bad("files has a duplicate entry");
  if (!files.includes("LICENSE")) bad("files lacks LICENSE");
  if (!files.includes(DIST_GLOB)) bad(`files lacks ${DIST_GLOB}`);
  const shipped = new Set(files.filter((entry) => entry !== DIST_GLOB));
  for (const file of shipped) {
    if (file.includes("*")) bad(`files holds glob ${file}`);
    if (file.includes("..")) bad(`files escapes the package: ${file}`);
    if (/^dist\/.*\.(?:css|d\.ts)$/u.test(file)) continue;
    if (!isFile(join(pkgDir, file))) bad(`shipped file ${file} is missing`);
    if (LICENCES.has(file)) continue;
    if (!ASSET.test(file))
      bad(`shipped file ${file} must be a declaration in dist or an asset`);
    if (/(?:__fixtures__|\.test\.|\.spec\.)/u.test(file))
      bad(`files holds a test or fixture: ${file}`);
  }
  const buildConfig = readJson<{ files?: readonly string[] }>(
    join(pkgDir, "tsconfig.build.json"),
  );
  if (buildConfig.files === undefined) bad("tsconfig.build.json has no files");
  const buildFiles = buildConfig.files.map(normalize);
  if (new Set(buildFiles).size !== buildFiles.length)
    bad("tsconfig.build.json has a duplicate file");
  for (const file of buildFiles)
    if (!/\.tsx?$/u.test(file)) bad(`${file} is not TypeScript`);
  const buildSet = new Set(buildFiles);
  const publish = manifest.publishConfig ?? {};
  const publishExports = publish.exports ?? {};
  const publishImports = publish.imports ?? {};
  const publishBin = publish.bin ?? {};
  const assetSources = new Set(
    [...Object.values(publishExports), ...Object.values(publishImports)]
      .filter(
        (target): target is string =>
          typeof target === "string" &&
          ASSET.test(target) &&
          target !== "./package.json",
      )
      .map(normalize),
  );
  const declarations = buildFiles
    .map(declarationOf)
    .filter((file) => shipped.has(file));
  const expected = new Set([
    ...declarations,
    ...assetSources,
    ...[...LICENCES].filter((file) => isFile(join(pkgDir, file))),
  ]);
  const missing = [...expected].filter((file) => !shipped.has(file));
  const extra = [...shipped].filter((file) => !expected.has(file));
  if (missing.length > 0) bad(`files lacks ${missing.join(", ")}`);
  if (extra.length > 0)
    bad(`files has unlisted shipped files: ${extra.join(", ")}`);
  validateEntries(`${folder} publishConfig.exports`, publishExports, {
    shipped,
    buildFiles: buildSet,
  });
  validateEntries(`${folder} publishConfig.imports`, publishImports, {
    shipped,
    buildFiles: buildSet,
  });
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    if (typeof target !== "string") continue;
    const source = normalize(target);
    if (!buildSet.has(source)) continue;
    const entry = publishExports[key];
    if (entry === undefined)
      bad(`publishConfig.exports lacks shipped export ${key}`);
    if (typeof entry !== "object" || entry === null)
      bad(`publishConfig.exports["${key}"] is not a types/default entry`);
    const record = entry as Record<string, unknown>;
    if (
      typeof record.types !== "string" ||
      normalize(record.types) !== declarationOf(source)
    )
      bad(
        `publishConfig.exports["${key}"] does not map types to ${declarationOf(source)}`,
      );
    if (record.default !== `./${distPathOf(source)}`)
      bad(
        `publishConfig.exports["${key}"] does not map default to ./${distPathOf(source)}`,
      );
  }
  const usedInternal = new Set<string>();
  for (const file of buildFiles) {
    const text = readFileSync(join(pkgDir, file), "utf8");
    const license = SPDX_LICENSE.exec(text)?.[0];
    if (license !== undefined && license !== manifest.license)
      bad(
        `${file} is under ${license}, so the ${manifest.license} tarball cannot hold it`,
      );
    for (const match of text.matchAll(
      /(?:from\s+|import\s*\(\s*|import\s+)["']#[^"']+["']/gu,
    ))
      usedInternal.add(match[0].split(/["']/u)[1]!);
  }
  for (const key of usedInternal)
    if (publishImports[key] === undefined)
      bad(`shipped code imports ${key}, which publishConfig.imports lacks`);
  for (const [name, target] of Object.entries(publishBin)) {
    if (!target.startsWith("./dist/") || !target.endsWith(".js"))
      bad(`bin ${name} does not point at dist JavaScript: ${target}`);
    const source = target.slice("./dist/".length).replace(/\.js$/u, ".ts");
    if (!buildSet.has(source))
      bad(
        `bin ${name} target ${target} has no ${source} in tsconfig.build.json`,
      );
  }
  return { shipped, buildFiles };
}

function packPackage(root: string, folder: string, scratch: string): string {
  const pkgDir = join(root, folder);
  const packDir = join(scratch, `pack-${folder.replace("/", "-")}`);
  mkdirSync(packDir, { recursive: true });
  const dist = join(pkgDir, "dist");
  rmSync(dist, { recursive: true, force: true });
  mustRun(`${folder}: pack`, "pnpm", {
    args: ["pack", "--pack-destination", packDir],
    cwd: pkgDir,
  });
  rmSync(dist, { recursive: true, force: true });
  const tarballs = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length !== 1)
    fail(`${folder}: pnpm pack wrote ${tarballs.join(", ")}`);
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
  const bad = (message: string): never => fail(`${folder}: ${message}`);
  const listing = mustRun(`${folder}: list tarball`, "tar", {
    args: ["-tzf", tarball],
  }).stdout;
  const packedFiles = new Set(
    listing
      .split("\n")
      .map((line) => line.trim().replace(/^package\//u, ""))
      .filter((line) => line !== "" && line !== "package"),
  );
  const expected = new Set([
    "package.json",
    ...shipped,
    ...buildFiles.map(distPathOf),
  ]);
  const missing = [...expected].filter((file) => !packedFiles.has(file));
  const extra = [...packedFiles].filter((file) => !expected.has(file));
  if (missing.length > 0) bad(`packed form lacks ${missing.join(", ")}`);
  if (extra.length > 0)
    bad(`packed form holds unexpected files: ${extra.join(", ")}`);
  const unpacked = join(scratch, `unpacked-${folder.replace("/", "-")}`);
  rmSync(unpacked, { recursive: true, force: true });
  mkdirSync(unpacked, { recursive: true });
  mustRun(`${folder}: extract tarball`, "tar", {
    args: ["-xzf", tarball, "-C", unpacked],
  });
  const pkgDir = join(unpacked, "package");
  const packedManifest = readJson<Manifest>(join(pkgDir, "package.json"));
  if (packedManifest.name !== manifest.name) bad("packed name differs");
  if (packedManifest.version !== manifest.version)
    bad("packed version differs");
  if (packedManifest.license !== manifest.license)
    bad("packed license differs");
  if (packedManifest.private !== undefined) bad("packed manifest has private");
  for (const section of ["exports", "imports", "bin"] as const)
    assert.deepEqual(
      packedManifest[section],
      manifest.publishConfig?.[section],
      `${folder}: packed ${section} differs from publishConfig.${section}`,
    );
  for (const section of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
  ] as const)
    for (const [name, version] of Object.entries(packedManifest[section] ?? {}))
      if (version.startsWith("workspace:") || version.startsWith("catalog:"))
        bad(`packed ${section}.${name} keeps ${version}`);
  for (const [section, entries] of [
    ["exports", packedManifest.exports],
    ["imports", packedManifest.imports],
    ["bin", packedManifest.bin],
  ] as const)
    for (const target of Object.values(entries ?? {}).flatMap(entryTargets))
      if (!packedFiles.has(normalize(target)))
        bad(`packed ${section} names missing ${target}`);
  for (const file of [...packedFiles].filter(
    (entry) => entry.startsWith("dist/") && entry.endsWith(".js"),
  )) {
    const text = readFileSync(join(pkgDir, file), "utf8");
    for (const match of text.matchAll(
      /(?:from\s*|import\s*\(\s*|import\s+)["']\.\.?\/[^"']+["']/gu,
    )) {
      const specifier = match[0].split(/["']/u)[1]!;
      const target = normalize(
        relative(pkgDir, resolve(dirname(join(pkgDir, file)), specifier))
          .split(sep)
          .join("/"),
      );
      if (!packedFiles.has(target)) bad(`${file} imports missing ${specifier}`);
    }
    for (const match of text.matchAll(
      /(?<![/\w-])oxlint-plugin-[a-z0-9-]+\.(?:ts|js)\b/gu,
    )) {
      const name = match[0].replace(/\.(?:ts|js)$/u, ".js");
      if (!packedFiles.has(`dist/${name}`))
        bad(`${file} names missing plugin ${match[0]}`);
    }
  }
}

function installedVersion(root: string, from: string, name: string): string {
  return readJson<{ version: string }>(
    join(root, from, "node_modules", name, "package.json"),
  ).version;
}

const IMPORT_ALL = `import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
for (const name of ${JSON.stringify(PACKAGES.map((name) => `@zotlit/${name}`))}) {
  const manifestPath = require.resolve(\`\${name}/package.json\`);
  const dir = dirname(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const [key, target] of Object.entries(manifest.exports ?? {})) {
    if (key === "./package.json") continue;
    if (typeof target === "string") {
      const bytes = readFileSync(join(dir, target));
      if (target.endsWith(".json")) JSON.parse(bytes.toString("utf8"));
      continue;
    }
    for (const [condition, path] of Object.entries(target ?? {}))
      if (typeof path !== "string" || !existsSync(join(dir, path)))
        throw new Error(\`\${name} \${key}: bad \${condition}\`);
    await import(key === "." ? name : \`\${name}/\${key.slice(2)}\`);
  }
  for (const [key, target] of Object.entries(manifest.imports ?? {}))
    for (const [condition, path] of Object.entries(
      typeof target === "string" ? { default: target } : (target ?? {}),
    ))
      if (typeof path !== "string" || !existsSync(join(dir, path)))
        throw new Error(\`\${name} \${key}: bad import \${condition}\`);
  console.log(\`\${name}: \${Object.keys(manifest.exports ?? {}).length} exports imported\`);
}
`;

const ZOTLIT_CHECK_CONFIG = `import { defineConfig } from "@zotlit/scripts/zotlit-check";

export default defineConfig({
  boundaries: [
    {
      scope: ["src/**/*.ts"],
      zone: "obsidian",
      forbid: ["node:fs"],
      rule: "A test boundary.",
    },
  ],
  secrets: [
    {
      files: ["src/**/*.ts"],
      "secret-at-source": {},
      "secret-sink": { names: ["authorization"] },
    },
  ],
});
`;

function writeConsumer(
  root: string,
  consumer: string,
  tarballs: Readonly<Record<PackageName, string>>,
): void {
  const versions = Object.fromEntries([
    ...["@effect/tsgo", "effect", "oxfmt", "oxlint"].map(
      (name) =>
        [name, installedVersion(root, "packages/config", name)] as const,
    ),
    ["react", installedVersion(root, "assets/logo", "react")] as const,
    ...["tsrs", "vitest", "vite", "@inlang/paraglide-js"].map(
      (name) =>
        [name, installedVersion(root, "packages/scripts", name)] as const,
    ),
  ]);
  const spec = (file: string) =>
    `file:${relative(consumer, file).split(sep).join("/")}`;
  const configSpec = spec(tarballs.config);
  writeFileSync(
    join(consumer, "package.json"),
    `${JSON.stringify(
      {
        name: "zotlit-shared-tooling-consumer",
        private: true,
        type: "module",
        dependencies: {
          "@zotlit/brand": spec(tarballs.brand),
          "@zotlit/config": configSpec,
          "@zotlit/scripts": spec(tarballs.scripts),
          "@zotlit/shared": spec(tarballs.shared),
        },
        devDependencies: versions,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(consumer, "pnpm-workspace.yaml"), "packages: []\n");
  writeFileSync(join(consumer, ".gitignore"), "node_modules\n");
  mkdirSync(join(consumer, "src"), { recursive: true });
  for (const [path, content] of Object.entries({
    "message.txt": "feat: test the packed bins\n",
    "attribution.txt":
      "feat: test\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n",
    "import-all.mjs": IMPORT_ALL,
    "zotlit-check.config.ts": ZOTLIT_CHECK_CONFIG,
    "src/headers.ts": 'export const headers = { Authorization: "" };\n',
  }))
    writeFileSync(join(consumer, path), content);
  mustRun("consumer: git init", "git", {
    args: ["init", "--quiet"],
    cwd: consumer,
  });
}

function runBins(consumer: string, scratch: string): void {
  const manifest = readJson<Manifest>(
    join(consumer, "node_modules/@zotlit/scripts/package.json"),
  );
  const bins = Object.keys(manifest.bin ?? {}).toSorted();
  assert.deepEqual(
    bins,
    [
      "zotlit-agent-docs",
      "zotlit-ai-attribution",
      "zotlit-check",
      "zotlit-commit-tree",
      "zotlit-design-warnings",
      "zotlit-oxlint-config",
      "zotlit-prepare",
    ],
    "the check must run each bin of @zotlit/scripts",
  );
  const bin = (name: string) =>
    join(
      consumer,
      "node_modules/.bin",
      process.platform === "win32" ? `${name}.cmd` : name,
    );
  for (const name of bins)
    if (!existsSync(bin(name)))
      fail(`bin ${name} is missing from node_modules/.bin`);
  mustRun("bin zotlit-ai-attribution", bin("zotlit-ai-attribution"), {
    args: ["message", join(consumer, "message.txt")],
    cwd: consumer,
  });
  const rejected = run(
    bin("zotlit-ai-attribution"),
    ["message", join(consumer, "attribution.txt")],
    { cwd: consumer },
  );
  if (rejected.status !== 1)
    fail(
      `bin zotlit-ai-attribution did not reject an attribution line: exit ${rejected.status}`,
    );
  const gitDir = join(scratch, "commit-tree");
  mkdirSync(gitDir, { recursive: true });
  mustRun("bin zotlit-commit-tree: git init", "git", {
    args: ["init", "--quiet"],
    cwd: gitDir,
  });
  mustRun("bin zotlit-commit-tree", bin("zotlit-commit-tree"), {
    cwd: gitDir,
  });
  mustRun("bin zotlit-agent-docs", bin("zotlit-agent-docs"), {
    cwd: consumer,
  });
  writeFileSync(
    join(consumer, "README.md"),
    "Read the [guide](docs/missing.md).\n",
  );
  const broken = run(bin("zotlit-agent-docs"), [], { cwd: consumer });
  if (broken.status !== 1 || !broken.stderr.includes("docs/missing.md"))
    fail(
      `bin zotlit-agent-docs did not report the link: exit ${broken.status}\n${broken.stderr}`,
    );
  rmSync(join(consumer, "README.md"));
  const oxlintConfig = join(consumer, "oxlint.config.ts");
  writeFileSync(
    oxlintConfig,
    'export { default } from "@zotlit/config/oxlint";\n',
  );
  mustRun("bin zotlit-oxlint-config", bin("zotlit-oxlint-config"), {
    cwd: consumer,
  });
  writeFileSync(oxlintConfig, "export default {};\n");
  const bare = run(bin("zotlit-oxlint-config"), [], { cwd: consumer });
  if (bare.status !== 1 || !bare.stderr.includes("Extend the config"))
    fail(
      `bin zotlit-oxlint-config did not report the config: exit ${bare.status}\n${bare.stderr}`,
    );
  rmSync(oxlintConfig);
  mustRun("bin zotlit-design-warnings", bin("zotlit-design-warnings"), {
    cwd: consumer,
    input: `${JSON.stringify({ findings: [] })}\n`,
  });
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
  mustRun("bin zotlit-prepare", bin("zotlit-prepare"), {
    cwd: consumer,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
      STUB_LOG: stubLog,
    },
  });
  const prepareLog = readFileSync(stubLog, "utf8");
  if (!prepareLog.includes("effect-tsgo patch --no-typescript --oxlint --tsrs"))
    fail("bin zotlit-prepare did not run effect-tsgo patch");
  if (!prepareLog.includes("lefthook install"))
    fail("bin zotlit-prepare did not run lefthook install");
  const found = run(bin("zotlit-check"), [], { cwd: consumer });
  if (found.status !== 1 || !found.stderr.includes("[secret-sink]"))
    fail(
      `bin zotlit-check did not report the header: exit ${found.status}\n${found.stderr}`,
    );
  writeFileSync(
    join(consumer, "src/headers.ts"),
    '// zotlit-check-disable-next-line secret-sink -- a test of the directive\nexport const headers = { Authorization: "" };\n',
  );
  const passed = mustRun("bin zotlit-check", bin("zotlit-check"), {
    cwd: consumer,
  });
  if (!passed.stdout.includes("1 file(s) behind a module boundary"))
    fail(`bin zotlit-check ran no boundary: ${passed.stdout}`);
}

async function main(): Promise<void> {
  const root = await getWorkspaceRoot(import.meta.dirname);
  const scratchParent = join(root, ".scratch", "shared-tooling-pkg");
  mkdirSync(scratchParent, { recursive: true });
  const scratch = mkdtempSync(join(scratchParent, "run-"));
  try {
    const tarballs = {} as Record<PackageName, string>;
    const versions = {} as Record<PackageName, string>;
    for (const name of PACKAGES) {
      const folder = FOLDERS[name];
      const pkgDir = join(root, folder);
      step = `validate ${name} manifest and lists`;
      const manifest = readJson<Manifest>(join(pkgDir, "package.json"));
      versions[name] = manifest.version;
      const { shipped, buildFiles } = validatePackage(folder, manifest, pkgDir);
      step = `pack ${name}`;
      const tarball = packPackage(root, folder, scratch);
      step = `inspect ${name} tarball`;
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
    step = "install tarballs in a scratch consumer";
    writeConsumer(root, consumer, tarballs);
    mustRun("consumer: install tarballs", "pnpm", {
      args: [
        "install",
        "--ignore-scripts",
        "--prefer-offline",
        "--reporter=append-only",
      ],
      cwd: consumer,
    });
    step = "check installed versions";
    for (const name of PACKAGES) {
      const installed = readJson<Manifest>(
        join(consumer, `node_modules/@zotlit/${name}/package.json`),
      );
      if (installed.version !== versions[name])
        fail(
          `@zotlit/${name}: installed version ${installed.version} differs from ${versions[name]}`,
        );
    }
    step = "import every export";
    const imported = mustRun("import every export", "node", {
      args: ["import-all.mjs"],
      cwd: consumer,
    });
    for (const name of PACKAGES)
      if (!imported.stdout.includes(`@zotlit/${name}:`))
        fail(`import-all printed: ${imported.stdout}`);
    step = "run every bin";
    runBins(consumer, scratch);
    if (output) {
      mkdirSync(output, { recursive: true });
      for (const name of PACKAGES)
        copyFileSync(tarballs[name], join(output, `${name}.tgz`));
    }
    rmSync(scratch, { recursive: true, force: true });
    console.log(
      `shared-packages: ${PACKAGES.map((name) => `@zotlit/${name} ${versions[name]}`).join(", ")} pack, install, import every export and run every bin.`,
    );
  } catch (error) {
    console.error(
      `Shared packages check failed at ${step}. Scratch: ${scratch}`,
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
