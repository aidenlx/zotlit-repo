#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { Requirements } from "./requirements.ts";
import { elfRequirements, peImports } from "./requirements.ts";

const PLATFORMS = [
  "linux-x64",
  "linux-arm64",
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
] as const;

const { values } = parseArgs({
  options: {
    version: { type: "string" },
    work: { type: "string" },
    out: { type: "string" },
  },
});
const { version } = values;
if (
  version === undefined ||
  values.work === undefined ||
  values.out === undefined
) {
  console.error(
    "Usage: node scripts/electron-facts.ts --version <electron version> --work <empty directory> --out <facts.json>",
  );
  process.exit(2);
}
const work = resolve(values.work);
const release = `https://github.com/electron/electron/releases/download/v${version}`;

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok)
    throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return Buffer.from(await response.arrayBuffer());
}

const llvm = join(
  execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim(),
  "lib",
  "rustlib",
  execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim(),
  "bin",
);
const RUNTIME = /^(?:vcruntime|msvcp|ucrtbase|api-ms-win-crt-)/iu;

function tool(name: string, args: readonly string[]): string {
  return execFileSync(join(llvm, name), args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
}

const sums = new Map(
  (await download(`${release}/SHASUMS256.txt`))
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+\*?/u))
    .filter((fields): fields is [string, string] => fields.length === 2)
    .map(([sha256, name]) => [name, sha256]),
);
const archives: Record<string, string> = {};
const linux: Record<
  string,
  Requirements & { shipped: Record<string, Requirements> }
> = {};
const win32: Record<
  string,
  { imports: string[]; shipped: string[]; runtime: Record<string, string[]> }
> = {};
for (const platform of PLATFORMS) {
  const archive = `electron-v${version}-${platform}.zip`;
  const bytes = await download(`${release}/${archive}`);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sums.get(archive) !== sha256)
    throw new Error(`${archive}: SHA-256 ${sha256} is not the published one`);
  archives[archive] = sha256;
  if (platform.startsWith("darwin")) continue;
  const directory = join(work, platform);
  mkdirSync(directory);
  writeFileSync(join(directory, archive), bytes);
  const files = join(directory, "files");
  execFileSync("unzip", ["-q", join(directory, archive), "-d", files]);
  const arch = platform.split("-")[1] ?? "";
  const names = readdirSync(files);
  if (platform.startsWith("linux")) {
    const shipped: Record<string, Requirements> = {};
    for (const name of names.filter((file) => file.endsWith(".so")))
      shipped[name] = elfRequirements(
        tool("llvm-objdump", ["-p", join(files, name)]),
      );
    linux[arch] = {
      ...elfRequirements(tool("llvm-objdump", ["-p", join(files, "electron")])),
      shipped,
    };
  } else {
    const shipped = names.filter((file) => file.endsWith(".dll"));
    const runtime: Record<string, string[]> = {};
    for (const name of ["electron.exe", ...shipped]) {
      const imports = peImports(
        tool("llvm-readobj", ["--coff-imports", join(files, name)]),
      );
      const crt = imports.filter((dll) => RUNTIME.test(dll));
      if (crt.length > 0) runtime[name] = crt;
    }
    const imports = peImports(
      tool("llvm-readobj", ["--coff-imports", join(files, "electron.exe")]),
    );
    win32[arch] = { imports, shipped, runtime };
  }
}
const facts = {
  electron: version,
  release,
  generated: Temporal.Now.plainDateISO().toString(),
  archives,
  linux,
  win32,
};
writeFileSync(resolve(values.out), `${JSON.stringify(facts, null, 2)}\n`);
console.log(`${values.out}: the requirements of Electron ${version}`);
