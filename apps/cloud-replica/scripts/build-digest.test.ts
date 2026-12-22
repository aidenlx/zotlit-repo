import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";

import { REPOSITORY } from "./bundle.ts";

const run = (command: string, args: readonly string[], cwd: string) =>
  execFileSync(command, args, { cwd, encoding: "utf8" });

function packTree(tree: string, out: string) {
  const printed = run(
    process.execPath,
    [
      "--import",
      join(tree, "packages/config/sql-register.ts"),
      join(tree, "apps/cloud-replica/scripts/pack.ts"),
      "--out",
      out,
    ],
    tree,
  );
  const [file] = /\S*cloud-replica-[0-9a-f]{64}\.tar\.gz/u.exec(printed) ?? [];
  if (file === undefined)
    throw new Error(`pack.ts printed no tarball: ${printed}`);
  return {
    file,
    digest: basename(file, ".tar.gz").slice("cloud-replica-".length),
  };
}

function copyTree() {
  const work = mkdtempDisposableSync(join(tmpdir(), "cloud-replica-digest-"));
  const tree = join(work.path, "tree");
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
  run("git", ["init", "--quiet"], tree);
  run("git", ["add", "--all"], tree);
  run(
    "git",
    [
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
    ],
    tree,
  );
  run(
    "pnpm",
    ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"],
    tree,
  );
  return {
    tree,
    pack: () => packTree(tree, join(work.path, "out")),
    [Symbol.dispose]: () => work.remove(),
  };
}

function digestWith(path: string, change: (text: string) => string) {
  using copy = copyTree();
  const before = readFileSync(join(copy.tree, path), "utf8");
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(join(copy.tree, path), after);
  return copy.pack().digest;
}

const appended = (text: string) => `${text}\nAn edit.\n`;

let base: string;

beforeAll(() => {
  using out = mkdtempDisposableSync(join(tmpdir(), "cloud-replica-digest-"));
  base = packTree(REPOSITORY, out.path).digest;
});

describe("the build digest of the Cloud Replica Worker", () => {
  test("is the same for a copy of the tree at another path and another commit", () => {
    using copy = copyTree();
    expect(copy.pack().digest).toBe(base);
  });

  test.each([
    [
      "a licence text of licences/",
      "licences/sqlite-wasm-LICENSE.md",
      appended,
    ],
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

  test("changes with an installed file of a bundled package", () => {
    using copy = copyTree();
    const installed = (root: string) =>
      join(
        realpathSync(join(root, "packages/config/node_modules/arkregex")),
        "out/regex.js",
      );
    const original = readFileSync(installed(copy.tree), "utf8");
    const changed = original.replace(
      "{ as: regex }",
      '{ as: regex, changed: "in node_modules" }',
    );
    expect(changed).not.toBe(original);
    rmSync(installed(copy.tree));
    writeFileSync(installed(copy.tree), changed);
    expect(readFileSync(installed(REPOSITORY), "utf8")).toBe(original);

    const { file: tarball, digest } = copy.pack();
    expect(digest).not.toBe(base);
    const unpacked = join(dirname(tarball), "build");
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", tarball, "-C", unpacked]);
    expect(readFileSync(join(unpacked, "worker.mjs"), "utf8")).toContain(
      'changed: "in node_modules"',
    );
  });
});
