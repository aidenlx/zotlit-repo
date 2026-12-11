import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { REPOSITORY } from "./bundle.ts";

const work = mkdtempSync(join(tmpdir(), "cloud-replica-digest-"));
const tree = join(work, "tree");
let base: string;

const run = (command: string, args: readonly string[], cwd = tree) =>
  execFileSync(command, args, { cwd, encoding: "utf8" });

function packTree(from = tree) {
  const printed = run(
    process.execPath,
    [
      join(from, "apps/cloud-replica/scripts/pack.ts"),
      "--out",
      mkdtempSync(join(work, "out-")),
    ],
    from,
  );
  const [file] = /\S*cloud-replica-[0-9a-f]{64}\.tar\.gz/u.exec(printed) ?? [];
  if (file === undefined)
    throw new Error(`pack.ts printed no tarball: ${printed}`);
  return {
    file,
    digest: basename(file, ".tar.gz").slice("cloud-replica-".length),
  };
}

function digestWith(path: string, change: (text: string) => string) {
  const before = readFileSync(join(tree, path), "utf8");
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(join(tree, path), after);
  try {
    return packTree().digest;
  } finally {
    writeFileSync(join(tree, path), before);
  }
}

const appended = (text: string) => `${text}\nAn edit.\n`;

beforeAll(() => {
  const files = run(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    REPOSITORY,
  )
    .split("\0")
    .filter((path) => path !== "" && existsSync(join(REPOSITORY, path)));
  for (const path of [...files, "packages/search-tokenizer/libraries"]) {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    cpSync(join(REPOSITORY, path), join(tree, path), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  run("git", ["init", "--quiet"]);
  run("git", ["add", "--all"]);
  run("git", [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "--quiet",
    "--no-verify",
    "--message",
    "another commit",
  ]);
  run("pnpm", [
    "install",
    "--offline",
    "--frozen-lockfile",
    "--ignore-scripts",
  ]);
  base = packTree().digest;
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("the build digest of the Cloud Replica Worker", () => {
  test("is the same for a copy of the tree at another path and another commit", () => {
    expect(packTree(REPOSITORY).digest).toBe(base);
  });

  test.each([
    ["a licence text of licences/", "licences/drizzle-orm-LICENSE", appended],
    ["the root NOTICE", "NOTICE", appended],
    [
      "the header that worker-notices.ts writes",
      "packages/scripts/lib/shell/worker-notices.ts",
      (text: string) =>
        text.replace(
          "This file bundles these packages under their own licences:",
          "This file bundles these packages under the licences below:",
        ),
    ],
  ])("changes with %s", (_, path, change) => {
    expect(digestWith(path, change)).not.toBe(base);
  });

  test.each([
    [
      "a file of the plugin",
      "apps/obsidian/src/capabilities.ts",
      (text: string) => `${text}\n// An edit.\n`,
    ],
    ["a doc", "docs/CI_SETUP.md", appended],
  ])("holds with %s", (_, path, change) => {
    expect(digestWith(path, change)).toBe(base);
  });

  test("changes with a pnpm patch of a bundled package under a key with no version", () => {
    const file = "out/regex.js";
    const installed = (root: string) =>
      join(
        realpathSync(join(root, "packages/config/node_modules/arkregex")),
        file,
      );
    const original = readFileSync(installed(tree), "utf8");
    const patched = original.replace(
      "{ as: regex }",
      '{ as: regex, patched: "by pnpm" }',
    );
    expect(patched).not.toBe(original);
    const lines = (text: string) => text.replace(/\n$/u, "").split("\n");
    writeFileSync(
      join(tree, "patches/arkregex.patch"),
      [
        `diff --git a/${file} b/${file}`,
        `--- a/${file}`,
        `+++ b/${file}`,
        `@@ -1,${lines(original).length} +1,${lines(patched).length} @@`,
        ...lines(original).map((line) => `-${line}`),
        ...lines(patched).map((line) => `+${line}`),
        "",
      ].join("\n"),
    );
    const workspace = join(tree, "pnpm-workspace.yaml");
    writeFileSync(
      workspace,
      readFileSync(workspace, "utf8").replace(
        "patchedDependencies:\n",
        "patchedDependencies:\n  arkregex: patches/arkregex.patch\n",
      ),
    );
    run("pnpm", [
      "install",
      "--prefer-offline",
      "--no-frozen-lockfile",
      "--ignore-scripts",
      "--package-import-method",
      "copy",
    ]);
    expect(readFileSync(join(tree, "pnpm-lock.yaml"), "utf8")).toMatch(
      /patchedDependencies:\n(?: {2}\S.*\n)*? {2}arkregex:/u,
    );
    expect(readFileSync(installed(REPOSITORY), "utf8")).toBe(original);

    const { file: tarball, digest } = packTree();
    expect(digest).not.toBe(base);
    const unpacked = join(work, "patched");
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", tarball, "-C", unpacked]);
    expect(readFileSync(join(unpacked, "worker.mjs"), "utf8")).toContain(
      'patched: "by pnpm"',
    );
  });
});
