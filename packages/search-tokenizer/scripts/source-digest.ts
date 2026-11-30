#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

export const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");

export const SOURCE_FILES: readonly string[] = [
  ...[
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "build.rs",
    "src",
    "c",
    "sqlite",
    "toolchain.json",
    "electron.json",
    "scripts/build-native.ts",
    "scripts/requirements.ts",
    "scripts/build-linux.sh",
    "scripts/build-engine.sh",
    "scripts/strip-wasm.ts",
  ].map((path) => `packages/search-tokenizer/${path}`),
  ".github/workflows/search-tokenizer.yml",
];

const git = (root: string, args: readonly string[], input?: string) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", input });

export function sourceDigest(root: string = REPOSITORY_ROOT): string {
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
  return createHash("sha256")
    .update(paths.map((path, index) => `${blobs[index]} ${path}\n`).join(""))
    .digest("hex");
}

if (import.meta.main)
  await yargs(hideBin(process.argv))
    .usage(
      "source-digest: print the SHA-256 digest of the source files that determine the Search Tokenizer libraries and the SQLite Engine",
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
        "The Search Tokenizer workflow writes it into the file SOURCE_DIGEST of its artifact search-tokenizer-libraries; the release check of apps/resources/scripts/search-tokenizer-libraries.ts compares it with the digest of the tree being released.",
      ].join("\n"),
    )
    .strict()
    .parse();
