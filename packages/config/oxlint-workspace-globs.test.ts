import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const originalCwd = process.cwd();
const temporary = realpathSync(mkdtempSync(join(tmpdir(), "zotlit-")));
after(() => {
  process.chdir(originalCwd);
  rmSync(temporary, { recursive: true, force: true });
});
const workspaceRoot = join(temporary, ".scratch", "repo");
mkdirSync(join(workspaceRoot, "packages/app"), { recursive: true });
writeFileSync(join(workspaceRoot, "pnpm-workspace.yaml"), "packages: []\n");
process.chdir(join(workspaceRoot, "packages/app"));
const { matchesWorkspaceGlob } = await import("./oxlint-ast.ts");

void it("matches a glob from the root of a workspace below a dot folder", () => {
  const globs = ["**/packages/app/src/**"];
  assert.ok(
    matchesWorkspaceGlob(join(workspaceRoot, "packages/app/src/a.ts"), globs),
  );
  assert.ok(
    !matchesWorkspaceGlob(join(workspaceRoot, "packages/lib/src/a.ts"), globs),
  );
});
