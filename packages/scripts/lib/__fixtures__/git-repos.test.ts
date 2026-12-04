import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { git, writeGitConfig } from "./git-repos.ts";

it("writes a Windows path into a git config that git reads back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "git-config-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "gitconfig");
  const hooks = win32.join(
    "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\land-x",
    "no-hooks",
  );

  await writeGitConfig(file, { "user.name": "Test", "core.hooksPath": hooks });

  expect(
    await git(dir, "config", "--file", file, "--get", "core.hooksPath"),
  ).toBe(hooks);
});
