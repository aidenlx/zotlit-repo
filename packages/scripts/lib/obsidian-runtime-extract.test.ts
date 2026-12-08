import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import { runAsarExtractScript } from "./obsidian-runtime-extract.ts";

const fakeWorkspace = vi.hoisted(() => ({ root: "" }));
vi.mock("@pnpm/find-workspace-dir", () => ({
  findWorkspaceDir: async () => fakeWorkspace.root,
}));

it("hands a Windows archive path to the extract script unchanged", async () => {
  using workspace = mkdtempDisposableSync(join(tmpdir(), "zt-asar-extract-"));
  fakeWorkspace.root = workspace.path;
  const scripts = join(
    workspace.path,
    "packages",
    "scripts",
    "scripts",
    "obsidian-asar",
  );
  mkdirSync(scripts, { recursive: true });
  writeFileSync(
    join(scripts, "probe-version.mjs"),
    "console.log(JSON.stringify(process.argv.slice(2)));\n",
  );
  const archive = String.raw`C:\Users\runneradmin\AppData\Roaming\obsidian\obsidian-1.15.1.asar`;

  const { stdout } = await runAsarExtractScript("probe-version.mjs", archive);

  expect(JSON.parse(stdout)).toEqual(["--asar", archive]);
});
