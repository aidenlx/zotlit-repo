import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  REPOSITORY_ROOT,
  SOURCE_FILES,
  sourceDigest,
} from "./source-digest.ts";

describe("the source digest of the Search Tokenizer", () => {
  it("is the same for a checkout whose source files have CRLF line endings", async () => {
    const repository = await mkdtemp(join(tmpdir(), "zotlit-digest-"));
    try {
      const source = join(repository, "packages", "search-tokenizer", "src");
      await mkdir(source, { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: repository });
      await writeFile(
        join(repository, ".gitattributes"),
        "* text=auto eol=lf\n",
      );
      const lines = ["pub const VERSION: u32 = 3;", "pub fn fold() {}", ""];
      await writeFile(join(source, "lib.rs"), lines.join("\n"));
      const lf = sourceDigest(repository);
      await writeFile(join(source, "lib.rs"), lines.join("\r\n"));
      expect(sourceDigest(repository)).toBe(lf);
      await writeFile(
        join(source, "lib.rs"),
        lines.join("\n").replace("3", "4"),
      );
      expect(sourceDigest(repository)).not.toBe(lf);
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });

  it("has the inputs of the task libraries as its files, so a change of each file selects the tests that read the Tokenizer Build", async () => {
    const turbo = JSON.parse(
      await readFile(
        join(REPOSITORY_ROOT, "packages", "search-tokenizer", "turbo.json"),
        "utf8",
      ),
    ) as { tasks: { libraries: { inputs: string[] } } };
    expect(turbo.tasks.libraries.inputs.toSorted()).toEqual(
      SOURCE_FILES.map(
        (path) =>
          `$TURBO_ROOT$/${path}${statSync(join(REPOSITORY_ROOT, path)).isDirectory() ? "/**" : ""}`,
      ).toSorted(),
    );
  });

  it("of a commit is the digest of its clean checkout", async () => {
    const repository = await mkdtemp(join(tmpdir(), "zotlit-digest-"));
    try {
      const source = join(repository, "packages", "search-tokenizer", "src");
      const workflows = join(repository, ".github", "workflows");
      await mkdir(source, { recursive: true });
      await mkdir(workflows, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "--quiet");
      await writeFile(join(source, "lib.rs"), "pub fn fold() {}\n");
      await writeFile(join(source, "unicode.rs"), "pub fn map() {}\n");
      await writeFile(join(workflows, "search-tokenizer.yml"), "name: one\n");
      await writeFile(join(repository, "README.md"), "other\n");
      git("add", ".");
      git(
        "-c",
        "user.name=probe",
        "-c",
        "user.email=probe@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "-m",
        "one",
      );
      expect(sourceDigest(repository, "HEAD")).toBe(sourceDigest(repository));
      await writeFile(join(source, "lib.rs"), "pub fn fold() { }\n");
      expect(sourceDigest(repository, "HEAD")).not.toBe(
        sourceDigest(repository),
      );
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });

  it("changes when the build workflow changes", async () => {
    const repository = await mkdtemp(join(tmpdir(), "zotlit-digest-"));
    try {
      const workflows = join(repository, ".github", "workflows");
      await mkdir(workflows, { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: repository });
      await writeFile(join(workflows, "search-tokenizer.yml"), "name: one\n");
      const before = sourceDigest(repository);
      await writeFile(join(workflows, "search-tokenizer.yml"), "name: two\n");
      expect(sourceDigest(repository)).not.toBe(before);
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  });
});
