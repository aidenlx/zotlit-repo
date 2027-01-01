import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  chmod,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { containerCopyDigest } from "./__fixtures__/container-copy.ts";
import {
  buildFiles,
  commitDigest,
  copyDigest,
  worktreeCopyDigest,
} from "./source.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let repo: string;
let copy: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), "walk-source-repo-"));
  copy = await mkdtemp(join(tmpdir(), "walk-source-copy-"));
  git(repo, "init", "-q");
  await writeFile(
    join(repo, ".gitattributes"),
    "* text=auto eol=lf\n*.bin filter=lfs -text\n",
  );
  await writeFile(join(repo, "a.md"), "a\n");
  await writeFile(join(repo, "run.sh"), "echo\n");
  await chmod(join(repo, "run.sh"), 0o755);
  await symlink("a.md", join(repo, "link.md"));
  git(repo, "add", ".");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");
  git(repo, "commit", "-qm", "one");
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(copy, { recursive: true, force: true });
});

async function copyOf(files: Record<string, string>) {
  git(copy, "init", "-q");
  await writeFile(
    join(copy, ".gitattributes"),
    "* text=auto eol=lf\n*.bin filter=lfs -text\n",
  );
  await writeFile(join(copy, "run.sh"), "echo\n");
  await chmod(join(copy, "run.sh"), 0o755);
  await symlink("a.md", join(copy, "link.md"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(copy, path, ".."), { recursive: true });
    await writeFile(join(copy, path), text);
  }
  git(copy, "add", "-f", ".");
  return copyDigest(copy);
}

describe("the Run Container source index", () => {
  const config = "packages/dev-vault-build/turbo.json";

  beforeEach(async () => {
    await mkdir(join(repo, "packages/dev-vault-build"), { recursive: true });
    await writeFile(join(repo, config), '{"extends":["//"]}\n');
    git(repo, "add", config);
    git(repo, "commit", "-qm", "config");
  });

  it("keeps the clean commit digest when the container overrides Turbo caching", async () => {
    expect(await containerCopyDigest(repo, copy)).toBe(
      commitDigest(repo, "HEAD"),
    );
  });

  it("detects an unstaged edit to the tracked Turbo config even though the container replaces it", async () => {
    await writeFile(join(repo, config), '{"extends":["//"],"tasks":{}}\n');
    const digest = await containerCopyDigest(repo, copy);
    expect(digest).not.toBe(commitDigest(repo, "HEAD"));
    expect(digest).toBe(worktreeCopyDigest(repo));
  });
});

describe("the digest of the copied files", () => {
  it("equals the digest of the commit when the copy has the same files, and skips the Tokenizer Build", async () => {
    expect(
      await copyOf({
        "a.md": "a\n",
        "packages/search-tokenizer/libraries/libtok.so": "binary",
      }),
    ).toBe(commitDigest(repo, "HEAD"));
  });

  it("differs when a file of the copy has other content or the copy has another file", async () => {
    const head = commitDigest(repo, "HEAD");
    expect(await copyOf({ "a.md": "edited\n" })).not.toBe(head);
  });

  it("differs for an untracked file", async () => {
    expect(await copyOf({ "a.md": "a\n", "probe.txt": "x" })).not.toBe(
      commitDigest(repo, "HEAD"),
    );
  });

  it("hashes the files of the worktree, including unstaged edits and untracked files, as the container copy does", async () => {
    expect(copyDigest(repo)).toBe(commitDigest(repo, "HEAD"));
    await writeFile(join(repo, "a.md"), "edited\n");
    await writeFile(join(repo, "probe.txt"), "x");
    expect(worktreeCopyDigest(repo)).toBe(
      await copyOf({ "a.md": "edited\n", "probe.txt": "x" }),
    );
    expect(worktreeCopyDigest(repo)).not.toBe(commitDigest(repo, "HEAD"));
  });
});

describe("the files of the Tokenizer Build", () => {
  it("hashes the bytes of each file, so a binary changed with its SHA256SUMS line has another hash", async () => {
    const folder = join(copy, "packages/search-tokenizer/libraries");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "lib.so"), "built");
    const before = buildFiles(copy);
    await writeFile(join(folder, "lib.so"), "changed");
    await writeFile(join(folder, "SHA256SUMS"), "whatever  lib.so\n");
    expect(before["lib.so"]).not.toBe(buildFiles(copy)["lib.so"]);
  });
});
