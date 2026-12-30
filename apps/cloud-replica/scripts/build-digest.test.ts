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
import { expect, test } from "vitest";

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

const appended = (text: string) => `${text}\nAn edit.\n`;

function edit(file: string, change: (text: string) => string) {
  const before = readFileSync(file, "utf8");
  const after = change(before);
  expect(after).not.toBe(before);
  rmSync(file);
  writeFileSync(file, after);
}

const installed = (root: string) =>
  join(
    realpathSync(join(root, "packages/config/node_modules/arkregex")),
    "out/regex.js",
  );

test("the build digest changes with each input of the build, and with no other file, path or commit", () => {
  using out = mkdtempDisposableSync(join(tmpdir(), "cloud-replica-digest-"));
  const base = packTree(REPOSITORY, out.path).digest;
  using copy = copyTree();
  const original = readFileSync(installed(REPOSITORY), "utf8");

  edit(join(copy.tree, "apps/obsidian/src/capabilities.ts"), appended);
  edit(join(copy.tree, "docs/CI_SETUP.md"), appended);
  expect(copy.pack().digest).toBe(base);

  const seen = new Set([base]);
  for (const [input, file, change] of [
    [
      "a licence text",
      join(copy.tree, "licences/sqlite-wasm-LICENSE.md"),
      appended,
    ],
    ["the root NOTICE", join(copy.tree, "NOTICE"), appended],
    [
      "the header of the licences",
      join(copy.tree, "packages/scripts/lib/shell/bundled-notices.ts"),
      (text: string) =>
        text.replace(
          "This file bundles these packages under their own licences:",
          "This file bundles these packages under the licences below:",
        ),
    ],
    [
      "an installed file of a bundled package",
      installed(copy.tree),
      (text: string) =>
        text.replace(
          "{ as: regex }",
          '{ as: regex, changed: "in node_modules" }',
        ),
    ],
  ] as const) {
    edit(file, change);
    const { digest } = copy.pack();
    expect(seen, input).not.toContain(digest);
    seen.add(digest);
  }
  expect(readFileSync(installed(REPOSITORY), "utf8")).toBe(original);
});
