import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseLauncherArgs, worktreeFiles } from "./container-launch.ts";

describe("worktreeFiles", () => {
  it("lists the tracked and unignored files and the files of the Tokenizer Build, which git ignores", async () => {
    const root = await mkdtemp(join(tmpdir(), "zotlit-worktree-files-"));
    try {
      const libraries = join(root, "packages", "search-tokenizer", "libraries");
      await mkdir(join(libraries, "nested"), { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd: root });
      await writeFile(
        join(root, ".gitignore"),
        "packages/search-tokenizer/libraries/\nignored.txt\n",
      );
      await writeFile(join(root, "ignored.txt"), "");
      await writeFile(join(root, "kept.txt"), "");
      await writeFile(join(libraries, "SOURCE_DIGEST"), "");
      await writeFile(join(libraries, "sqlite-engine.wasm"), "");
      expect(
        worktreeFiles(root).split("\0").filter(Boolean).toSorted(),
      ).toEqual([
        ".gitignore",
        "kept.txt",
        "packages/search-tokenizer/libraries/SOURCE_DIGEST",
        "packages/search-tokenizer/libraries/sqlite-engine.wasm",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("parseLauncherArgs", () => {
  it("passes Vitest arguments through and runs once by default", () => {
    expect(
      parseLauncherArgs(["--project=desktop", "src/a.e2e.ts", "-t", "case"]),
    ).toEqual({
      kind: "run",
      repeat: 1,
      vitestArgs: ["--project=desktop", "src/a.e2e.ts", "-t", "case"],
    });
  });

  it("takes --repeat out of the Vitest arguments in both forms", () => {
    expect(parseLauncherArgs(["--repeat=3", "src/a.e2e.ts"])).toEqual({
      kind: "run",
      repeat: 3,
      vitestArgs: ["src/a.e2e.ts"],
    });
    expect(parseLauncherArgs(["src/a.e2e.ts", "--repeat", "2"])).toEqual({
      kind: "run",
      repeat: 2,
      vitestArgs: ["src/a.e2e.ts"],
    });
  });

  it("refuses a count that is not a whole number of 1 or more", () => {
    for (const argv of [
      ["--repeat=0"],
      ["--repeat=1.5"],
      ["--repeat=x"],
      ["--repeat"],
    ]) {
      expect(parseLauncherArgs(argv)).toMatchObject({ kind: "usage" });
    }
  });
});
