#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { parseAllDocuments } from "yaml";

import { LIBRARIES_DIR } from "@zotlit/search-tokenizer/libraries.ts";
import { sourceDigest as tokenizerDigest } from "@zotlit/search-tokenizer/source-digest.ts";

import type { WorkerBundle } from "./bundle.ts";
import { APP, buildFacts, bundleWorker, REPOSITORY } from "./bundle.ts";

const require = createRequire(import.meta.url);
const viteRequire = createRequire(require.resolve("vite"));

export interface DigestInputs {
  readonly files: readonly string[];
  readonly packages: readonly string[];
  readonly facts: readonly string[];
}

const SCRIPT = /\.[cm]?[jt]sx?$/u;

const repositoryPath = (file: string) =>
  relative(REPOSITORY, file).split(sep).join("/");

const BUILD_SCRIPTS = ["bundle.ts", "pack.ts", "source-digest.ts"].map(
  (script) => repositoryPath(join(APP, "scripts", script)),
);

function packageRoot(file: string): string {
  for (let dir = dirname(file); ; dir = dirname(dir))
    if (existsSync(join(dir, "package.json"))) return dir;
}

function npmPackage(file: string): string {
  const { name, version } = JSON.parse(
    readFileSync(join(packageRoot(file), "package.json"), "utf8"),
  ) as { name: string; version: string };
  return `${name}@${version}`;
}

export function digestInputs(bundle: WorkerBundle): DigestInputs {
  const rolldown = viteRequire("rolldown/experimental") as {
    resolveTsconfig: (file: string) => {
      readonly tsconfig: { readonly compilerOptions: unknown };
    } | null;
  };
  const files = new Set(BUILD_SCRIPTS);
  const packages = new Set([
    npmPackage(require.resolve("vite")),
    npmPackage(viteRequire.resolve("rolldown")),
  ]);
  const facts: string[] = [];
  for (const source of bundle.sourcePaths) {
    if (source.startsWith(LIBRARIES_DIR + sep)) continue;
    if (source.includes(`${sep}node_modules${sep}`)) {
      packages.add(npmPackage(source));
      continue;
    }
    files.add(repositoryPath(source));
    files.add(repositoryPath(join(packageRoot(source), "package.json")));
    const options = SCRIPT.test(source)
      ? rolldown.resolveTsconfig(source)?.tsconfig.compilerOptions
      : undefined;
    if (options !== undefined)
      facts.push(
        `compiler-options ${repositoryPath(source)} ${JSON.stringify(options)}`,
      );
  }
  const { commit: _commit, ...build } = buildFacts();
  facts.push(`build-facts ${JSON.stringify(build)}`);
  return {
    files: [...files].toSorted(),
    packages: [...packages].toSorted(),
    facts,
  };
}

interface Lockfile {
  readonly packages: Readonly<Record<string, { readonly resolution: unknown }>>;
  readonly patchedDependencies?: Readonly<Record<string, string>>;
}

function lockfileLines(root: string, packages: readonly string[]) {
  const documents = parseAllDocuments(
    readFileSync(join(root, "pnpm-lock.yaml"), "utf8"),
  ).map((document) => document.toJS() as Partial<Lockfile>);
  const lockfile: Lockfile = {
    packages: Object.fromEntries(
      documents.flatMap(({ packages = {} }) => Object.entries(packages)),
    ),
    patchedDependencies: Object.fromEntries(
      documents.flatMap(({ patchedDependencies = {} }) =>
        Object.entries(patchedDependencies),
      ),
    ),
  };
  return packages.map((name) => {
    const entry = lockfile.packages[name];
    if (entry === undefined)
      throw new Error(
        `pnpm-lock.yaml has no entry for ${name}, which the Cloud Replica Worker holds. Run pnpm install, then run the digest again.`,
      );
    const patch = lockfile.patchedDependencies?.[name];
    return `package ${name} ${JSON.stringify(entry.resolution)}${patch === undefined ? "" : ` patch ${patch}`}`;
  });
}

function blobLines(root: string, files: readonly string[]) {
  const blobs = execFileSync("git", ["hash-object", "--stdin-paths"], {
    cwd: root,
    encoding: "utf8",
    input: files.map((path) => `${path}\n`).join(""),
  })
    .trim()
    .split("\n");
  return files.map((path, index) => `file ${path} ${blobs[index]}`);
}

export function sourceDigest(
  inputs: DigestInputs,
  root: string = REPOSITORY,
): string {
  return createHash("sha256")
    .update(
      [
        ...blobLines(root, inputs.files),
        ...lockfileLines(root, inputs.packages),
        `tokenizer-build ${tokenizerDigest(root)}`,
        ...inputs.facts,
      ]
        .toSorted()
        .map((line) => `${line}\n`)
        .join(""),
    )
    .digest("hex");
}

if (import.meta.main)
  console.log(
    sourceDigest(digestInputs(await bundleWorker(join(APP, "src/index.ts")))),
  );
