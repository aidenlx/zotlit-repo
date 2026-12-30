#!/usr/bin/env node
import type { ExecFileSyncOptions, SpawnSyncOptions } from "node:child_process";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import type { PinnedFile } from "@zotlit/config/pinned-file";
import { copyPinnedFiles } from "@zotlit/config/pinned-file";

import type { Requirements } from "./requirements.ts";
import {
  elfRequirements,
  linuxFailures,
  windowsFailures,
} from "./requirements.ts";
import { copySqliteHeaders } from "./sqlite-headers.ts";

type Target =
  | "aarch64-apple-darwin"
  | "x86_64-apple-darwin"
  | "aarch64-pc-windows-msvc"
  | "x86_64-pc-windows-msvc"
  | "aarch64-unknown-linux-gnu"
  | "x86_64-unknown-linux-gnu";

type LinuxTarget = Extract<Target, `${string}-linux-gnu`>;

type Toolchain = {
  nodeApi: { headers: PinnedFile[] };
  rustup: { version: string; sha256: Record<LinuxTarget, string> };
  linux: {
    image: string;
    digests: Record<LinuxTarget, string>;
  };
  macos: { deploymentTarget: string; libraries: string[] };
};

type ElectronFacts = {
  electron: string;
  linux: Record<"arm64" | "x64", Requirements>;
  win32: Record<"arm64" | "x64", { imports: string[] }>;
};

type Build = {
  target: Target;
  work: string;
  headers: string;
  library: string;
};

const TARGETS: readonly Target[] = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "aarch64-pc-windows-msvc",
  "x86_64-pc-windows-msvc",
  "aarch64-unknown-linux-gnu",
  "x86_64-unknown-linux-gnu",
];
const ENTRY = "sqlite3_zotlit_init";
const ADDON_FILE = "native.node";
const ADDON_ENTRY = "napi_register_module_v1";
const arch = (target: Target) =>
  target.startsWith("aarch64") ? "arm64" : "x64";
const packageRoot = resolve(import.meta.dirname, "..");
const toolchain = JSON.parse(
  readFileSync(join(packageRoot, "toolchain.json"), "utf8"),
) as Toolchain;
const electron = JSON.parse(
  readFileSync(join(packageRoot, "electron.json"), "utf8"),
) as ElectronFacts;

function run(
  command: string,
  args: readonly string[],
  options: ExecFileSyncOptions = {},
): void {
  execFileSync(command, args, {
    stdio: "inherit",
    cwd: packageRoot,
    ...options,
  });
}

function output(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions = {},
): string {
  const result = spawnSync(command, args, {
    cwd: packageRoot,
    ...options,
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`,
    );
  return `${result.stdout}${result.stderr}`;
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function cargo(build: Build, env: NodeJS.ProcessEnv): string {
  run("rustup", ["target", "add", build.target], { env });
  run(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "--target",
      build.target,
      "--features",
      "extension-runtime",
    ],
    { env: { ...env, CARGO_TARGET_DIR: join(build.work, "target") } },
  );
  return join(build.work, "target", build.target, "release");
}

const darwinEnvironment: NodeJS.ProcessEnv = {
  ...process.env,
  MACOSX_DEPLOYMENT_TARGET: toolchain.macos.deploymentTarget,
};

function buildDarwin(build: Build): void {
  const archive = join(
    cargo(build, {
      ...darwinEnvironment,
      RUSTFLAGS: "-C force-unwind-tables=no",
    }),
    "libzotlit_search_tokenizer.a",
  );
  linkDarwin(build, ENTRY, ["c/extension.c", archive]);
}

function buildAddon(build: Build): void {
  linkDarwin(build, ADDON_ENTRY, [
    resolve(packageRoot, "../native/c/addon.c"),
    "-Wl,-undefined,dynamic_lookup",
  ]);
  const host = output("nm", ["-m", "-u", build.library])
    .split("\n")
    .filter((line) => line.includes("(dynamically looked up)"))
    .map((line) => line.trim().split(/\s+/u)[2] ?? "");
  const unexpected = host.filter((symbol) => !symbol.startsWith("_napi_"));
  expect(
    host.length > 0 && unexpected.length === 0,
    `The addon needs more of Electron than Node-API: ${unexpected.join(", ")}`,
  );
}

function linkDarwin(
  { target, headers, library }: Build,
  entry: string,
  inputs: readonly string[],
): void {
  const architecture = target.startsWith("aarch64") ? "arm64" : "x86_64";
  run(
    "cc",
    [
      "-arch",
      architecture,
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-dynamiclib",
      "-fno-unwind-tables",
      "-fno-asynchronous-unwind-tables",
      `-I${headers}`,
      ...inputs,
      `-Wl,-dead_strip,-exported_symbol,_${entry},-install_name,${basename(library)}`,
      "-o",
      library,
    ],
    { env: darwinEnvironment },
  );
  run("strip", ["-x", library]);
  run("codesign", ["--force", "--sign", "-", library]);
  const architectures = output("lipo", ["-archs", library]).trim();
  expect(
    architectures === architecture,
    `The library is for ${architectures}, not for ${architecture} alone`,
  );
  const exports = output("nm", ["-gU", library]).trim().split("\n");
  expect(
    exports.length === 1 && exports[0]?.endsWith(` _${entry}`) === true,
    `The library exports more than ${entry}: ${exports.join(", ")}`,
  );
  const minimum = output("vtool", ["-show-build", library])
    .split("\n")
    .map((line) => line.trim().split(/\s+/u))
    .find(([key]) => key === "minos")?.[1];
  expect(
    minimum === toolchain.macos.deploymentTarget,
    `The library needs macOS ${minimum}, not ${toolchain.macos.deploymentTarget}`,
  );
  const libraries = output("otool", ["-L", library])
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" (")[0] ?? "")
    .filter((path) => path !== "" && path !== basename(library));
  const unexpected = libraries.filter(
    (path) => !toolchain.macos.libraries.includes(path),
  );
  expect(
    libraries.length > 0 && unexpected.length === 0,
    `The library needs libraries beyond macOS itself: ${unexpected.join(", ")}`,
  );
  run("codesign", ["--verify", "--strict", library]);
  expect(
    output("codesign", ["-dv", library]).includes("Signature=adhoc"),
    "The library has no ad-hoc signature",
  );
}

const VC_TOOLS = {
  aarch64: "Microsoft.VisualStudio.Component.VC.Tools.ARM64",
  x86_64: "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
};

function developerEnvironment(target: Target): NodeJS.ProcessEnv {
  const arm64 = target.startsWith("aarch64");
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe",
  );
  const vcvarsall = output(vswhere, [
    "-latest",
    "-products",
    "*",
    "-requires",
    arm64 ? VC_TOOLS.aarch64 : VC_TOOLS.x86_64,
    "-find",
    "VC\\Auxiliary\\Build\\vcvarsall.bat",
  ]).trim();
  expect(
    vcvarsall !== "",
    `No Visual Studio installation has the C++ tools for ${target}`,
  );
  const architecture = arm64 ? "arm64" : "x64";
  const variables = output(
    "cmd.exe",
    ["/d", "/s", "/c", `""${vcvarsall}" ${architecture} >nul && set"`],
    {
      windowsVerbatimArguments: true,
    },
  );
  const env: NodeJS.ProcessEnv = {};
  for (const line of variables.split("\r\n")) {
    const at = line.indexOf("=");
    if (at > 0) env[line.slice(0, at)] = line.slice(at + 1);
  }
  return env;
}

function buildWindows(build: Build): void {
  const archive = join(
    cargo(build, {
      ...process.env,
      RUSTFLAGS: "-C target-feature=+crt-static",
    }),
    "zotlit_search_tokenizer.lib",
  );
  const env = developerEnvironment(build.target);
  run(
    "cl",
    [
      "-nologo",
      "-O2",
      "-MT",
      "-W4",
      "-WX",
      "-std:c11",
      "-Gy",
      "-Gw",
      "-Brepro",
      "-LD",
      `-I${build.headers}`,
      join(packageRoot, "c", "extension.c"),
      archive,
      "-link",
      "-OPT:REF",
      "-OPT:ICF",
      "-Brepro",
      `-OUT:${build.library}`,
    ],
    { env, cwd: build.work },
  );
  const exports = output("dumpbin", ["-nologo", "-exports", build.library], {
    env,
  })
    .split("\n")
    .map((line) => line.trim().split(/\s+/u))
    .filter(
      ([ordinal = "", hint = "", address = "", symbol]) =>
        symbol !== undefined &&
        /^\d+$/u.test(ordinal) &&
        /^[\dA-F]+$/u.test(hint) &&
        /^[\dA-F]{8}$/u.test(address),
    )
    .map((fields) => fields[3]);
  expect(
    exports.length === 1 && exports[0] === ENTRY,
    `The library exports more than ${ENTRY}: ${exports.join(", ")}`,
  );
  const imports = output("dumpbin", ["-nologo", "-dependents", build.library], {
    env,
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) => line.toLowerCase().endsWith(".dll") && !line.includes(" "),
    );
  const failures = windowsFailures(
    imports,
    electron.win32[arch(build.target)].imports,
  );
  expect(
    imports.length > 0 && failures.length === 0,
    `The library ${failures.join("; ")} (Electron ${electron.electron})`,
  );
}

function buildLinux(target: LinuxTarget, headers: string, out: string): void {
  const report = mkdtempSync(join(tmpdir(), "search-tokenizer-report-"));
  const registry = join(
    process.env.CARGO_HOME ?? join(homedir(), ".cargo"),
    "registry",
  );
  mkdirSync(registry, { recursive: true });
  run("docker", [
    "run",
    "--rm",
    "--platform",
    target.startsWith("aarch64") ? "linux/arm64" : "linux/amd64",
    "--volume",
    `${packageRoot}:/src:ro`,
    "--volume",
    `${headers}:/sqlite:ro`,
    "--volume",
    `${out}:/out`,
    "--volume",
    `${registry}:/tmp/cargo/registry`,
    "--volume",
    `${report}:/report`,
    `${toolchain.linux.image}@${toolchain.linux.digests[target]}`,
    "bash",
    "/src/scripts/build-linux.sh",
    target,
    toolchain.rustup.version,
    toolchain.rustup.sha256[target],
  ]);
  const ours = elfRequirements(
    readFileSync(join(report, "objdump.txt"), "utf8"),
  );
  rmSync(report, { recursive: true, force: true });
  const failures = linuxFailures(ours, electron.linux[arch(target)]);
  expect(
    ours.needed.length > 0 && failures.length === 0,
    `The library ${failures.join("; ")} (Electron ${electron.electron})`,
  );
  console.log(
    `Needs ${ours.needed.join(", ")}; ${Object.entries(ours.versions)
      .map(([family, version]) => `${family}_${version}`)
      .join(", ")}, within Electron ${electron.electron}`,
  );
}

const options = await yargs(hideBin(process.argv))
  .usage(
    "build-native: build the Search Tokenizer library of one desktop target, and for macOS the ZotLit Native Addon, and check them",
  )
  .option("target", {
    describe: "the Rust target triple",
    choices: TARGETS,
    demandOption: true,
  })
  .option("out", {
    describe: "the directory that receives the files",
    type: "string",
    demandOption: true,
  })
  .epilogue(
    [
      "The library is search-tokenizer.<dylib|dll|so> in --out, and it exports only " +
        `${ENTRY}.`,
      `macOS also gives ${ADDON_FILE}, the ZotLit Native Addon of packages/native. It exports only ${ADDON_ENTRY}, and from Electron it needs only Node-API.`,
      `macOS: deployment target ${toolchain.macos.deploymentTarget}, an ad-hoc signature, and no library beyond ${toolchain.macos.libraries.join(", ")}. It needs the Xcode command line tools.`,
      `Windows: the C runtime linked statically, and no DLL that Electron ${electron.electron} does not import. It needs the Visual Studio C++ tools of the target's architecture.`,
      `Linux: built in Docker in ${toolchain.linux.image}, with no library or symbol version beyond those of Electron ${electron.electron}.`,
      "The last lines give the SHA-256, the size in bytes and the path of each file.",
    ].join("\n"),
  )
  .strict()
  .parse();
const { target } = options;
const out = resolve(options.out);
mkdirSync(out, { recursive: true });
const extension = target.endsWith("darwin")
  ? "dylib"
  : target.endsWith("msvc")
    ? "dll"
    : "so";
const name = `search-tokenizer.${extension}`;
const files = target.endsWith("darwin") ? [name, ADDON_FILE] : [name];
const work = mkdtempSync(join(tmpdir(), "search-tokenizer-"));
try {
  const headers = join(work, "sqlite");
  await copySqliteHeaders(headers);
  if (target.endsWith("linux-gnu"))
    buildLinux(target as LinuxTarget, headers, out);
  else {
    const build = { target, work, headers, library: join(work, name) };
    if (target.endsWith("darwin")) {
      buildDarwin(build);
      const nodeApi = join(work, "node-api");
      await copyPinnedFiles(toolchain.nodeApi.headers, nodeApi);
      buildAddon({
        target,
        work,
        headers: nodeApi,
        library: join(work, ADDON_FILE),
      });
    } else buildWindows(build);
    for (const file of files) copyFileSync(join(work, file), join(out, file));
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
for (const file of files) {
  const bytes = readFileSync(join(out, file));
  console.log(
    `${createHash("sha256").update(bytes).digest("hex")}  ${bytes.length}  ${join(out, file)}`,
  );
}
