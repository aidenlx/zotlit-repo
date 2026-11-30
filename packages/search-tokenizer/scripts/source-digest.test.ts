import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { sourceDigest } from "./source-digest.ts";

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
