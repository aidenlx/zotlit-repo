import { deepEqual, ok } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { it } from "node:test";

const workspaceRoot = join(import.meta.dirname, "../..");
const expected = [
  "effecttsgo(floating-effect)",
  "effecttsgo(global-fetch-in-effect)",
];

void it("the Effect rules that ZotLit sets to error report through the oxlint binary", () => {
  const { stdout } = spawnSync(
    join(workspaceRoot, "node_modules/.bin/oxlint"),
    [
      "-c",
      join(import.meta.dirname, "oxlint.base.ts"),
      "--format=json",
      join(import.meta.dirname, "__fixtures__/effect-lint/floating.ts"),
    ],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  ok(stdout.startsWith("{"), stdout);
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: { code: string }[];
  };
  const codes = new Set(diagnostics.map(({ code }) => code));

  deepEqual(
    expected.filter((code) => !codes.has(code)),
    [],
  );
});
