#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

export const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");

export const SEARCH_TOKENIZER_FILES: readonly string[] = [
  ...[
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "build.rs",
    "src",
    "c",
    "toolchain.json",
    "electron.json",
    "scripts/build-native.ts",
    "scripts/requirements.ts",
    "scripts/sqlite-headers.ts",
    "scripts/build-linux.sh",
    "scripts/build-engine.sh",
    "scripts/strip-wasm.ts",
  ].map((path) => `packages/search-tokenizer/${path}`),
  ".github/workflows/search-tokenizer.yml",
];

export const SOURCE_FILES: readonly string[] = [
  ...SEARCH_TOKENIZER_FILES,
  "packages/native/c",
];

const git = (root: string, args: readonly string[], input?: string) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", input });

const digestOf = (entries: readonly (readonly [string, string])[]) =>
  createHash("sha256")
    .update(
      entries
        .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([path, blob]) => `${blob} ${path}\n`)
        .join(""),
    )
    .digest("hex");

function committedEntries(root: string, revision: string) {
  return git(root, [
    "ls-tree",
    "-r",
    "-z",
    "--full-tree",
    revision,
    "--",
    ...SOURCE_FILES,
  ])
    .split("\0")
    .filter((line) => line !== "")
    .map((line) => {
      const [meta = "", path = ""] = line.split("\t");
      return [path, meta.split(" ")[2] ?? ""] as const;
    });
}

export function sourceDigest(
  root: string = REPOSITORY_ROOT,
  revision?: string,
): string {
  if (revision !== undefined) return digestOf(committedEntries(root, revision));
  const paths = git(root, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "--full-name",
    "-z",
    "--",
    ...SOURCE_FILES,
  ])
    .split("\0")
    .filter((path) => path !== "")
    .toSorted();
  const blobs = git(
    root,
    ["hash-object", "--stdin-paths"],
    paths.map((path) => `${path}\n`).join(""),
  )
    .trim()
    .split("\n");
  return digestOf(paths.map((path, index) => [path, blobs[index] ?? ""]));
}

let treeDigestOnce: string | undefined;

export const treeDigest = (): string => (treeDigestOnce ??= sourceDigest());

if (import.meta.main) {
  const { default: yargs } = await import("yargs");
  const { hideBin } = await import("yargs/helpers");
  await yargs(hideBin(process.argv))
    .usage(
      "source-digest: print the SHA-256 digest of the source files that determine the Search Tokenizer libraries, the SQLite Engine and the ZotLit Native Addon",
    )
    .command(
      "$0",
      "print the digest of this checkout",
      () => {},
      () => console.log(sourceDigest()),
    )
    .epilogue(
      [
        `The files: the files that git lists (tracked, and untracked but not ignored) under ${SOURCE_FILES.join(", ")}.`,
        "The digest is the SHA-256 of one line for each file, sorted by path: the git blob id of its content (git hash-object, which applies the line-ending rules of .gitattributes) and its path from the repository root. It is the same in each checkout of one commit, on each OS and from each working directory.",
        "Add a file to SOURCE_FILES when a build starts to read it.",
        "The Search Tokenizer workflow writes it into the file SOURCE_DIGEST of its artifact search-tokenizer-libraries, and the store keeps that Tokenizer Build under it; scripts/tokenizer-build.ts gets the Tokenizer Build of this digest.",
      ].join("\n"),
    )
    .strict()
    .parse();
}
