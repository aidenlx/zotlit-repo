import assert from "node:assert/strict";
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { pathToFileURL } from "node:url";

const temporary = realpathSync(mkdtempSync(join(tmpdir(), "zotlit-")));
after(() => rmSync(temporary, { recursive: true, force: true }));
const workspaceRoot = join(temporary, ".scratch", "repo");
const config = join(workspaceRoot, "packages/config");
for (const name of ["package.json", "oxlint-ast.ts"])
  cpSync(join(import.meta.dirname, name), join(config, name));
const { matchesWorkspaceGlob } = (await import(
  pathToFileURL(join(config, "oxlint-ast.ts")).href
)) as typeof import("./oxlint-ast.ts");

void it("matches a glob from the root of a workspace below a dot folder", () => {
  const globs = ["**/packages/app/src/**"];
  assert.ok(
    matchesWorkspaceGlob(join(workspaceRoot, "packages/app/src/a.ts"), globs),
  );
  assert.ok(
    !matchesWorkspaceGlob(join(workspaceRoot, "packages/lib/src/a.ts"), globs),
  );
});
